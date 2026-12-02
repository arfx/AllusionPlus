import {
  app,
  BrowserWindow,
  BrowserWindowConstructorOptions,
  clipboard,
  dialog,
  Menu,
  nativeImage,
  nativeTheme,
  screen,
  session,
  shell,
  Rectangle,
  Tray,
} from 'electron';
import { execFile, spawn } from 'child_process';
import path from 'path';
import fse from 'fs-extra';
import { autoUpdater, UpdateInfo } from 'electron-updater';
import TrayIcon from '../resources/logo/png/full-color/allusion-logomark-fc-256x256.png';
import AppIcon from '../resources/logo/png/full-color/allusion-logomark-fc-512x512.png';
import TrayIconMac from '../resources/logo/png/black/allusionTemplate@2x.png'; // filename convention: https://www.electronjs.org/docs/api/native-image#template-image
import ClipServer, { IImportItem } from './clipper/server';
import { createBugReport, githubUrl } from '../common/config';
import { IS_DEV, IS_MAC } from '../common/process';
import { TagDTO, ROOT_TAG_ID } from './api/tag';
import { MainMessenger } from './ipc/main';
import { ExplorerDirectoryEntry, WindowSystemButtonPress } from './ipc/messages';
import { isPerfEnabled, recordPerf, recordPerfEvent, writePerfLine } from '../common/perf';
import { monitorEventLoopDelay } from 'perf_hooks';


const eventLoopDelayMonitor = monitorEventLoopDelay({ resolution: 20 });
if (isPerfEnabled()) {
  eventLoopDelayMonitor.enable();
  setInterval(() => {
    const meanMs = eventLoopDelayMonitor.mean / 1e6;
    const maxMs = eventLoopDelayMonitor.max / 1e6;
    writePerfLine(`[perf] main.eventLoopDelay mean=${meanMs.toFixed(1)}ms max=${maxMs.toFixed(1)}ms`);
    eventLoopDelayMonitor.reset();
  }, 1000).unref();
}

const explorerRemoteDriveLetters = new Set<string>();
const activeRecursiveExplorerPaths = new Set<string>();
const EXPLORER_REMOTE_READ_TIMEOUT_MS = 1800;
const EXPLORER_CHUNK_SIZE = 200;
const EXPLORER_IGNORED_DIRECTORIES = new Set([
  'recovery',
  'system volume information',
  '$recycle.bin',
  'node_modules',
  '.git',
]);

const isRemoteExplorerPath = (absolutePath: string): boolean => {
  if (absolutePath.startsWith('\\\\')) return true;
  const drive = absolutePath.match(/^([a-zA-Z]):[\\/]/);
  return !!drive && explorerRemoteDriveLetters.has(drive[1].toUpperCase());
};

const readExplorerDirents = async (absolutePath: string): Promise<import('fs').Dirent[]> => {
  const startedAt = performance.now();
  const request = fse.readdir(absolutePath, { withFileTypes: true });
  if (!isRemoteExplorerPath(absolutePath)) {
    const entries = await request;
    recordPerf('explorer.readdir', performance.now() - startedAt);
    return entries;
  }

  let timeout: NodeJS.Timeout | undefined;
  try {
    const outcome = await Promise.race([
      request.then((entries) => ({ entries })),
      new Promise<{ timeout: true }>((resolve) => {
        timeout = setTimeout(() => resolve({ timeout: true }), EXPLORER_REMOTE_READ_TIMEOUT_MS);
      }),
    ]);
    if ('timeout' in outcome) {
      throw new Error(`Network location did not respond within ${EXPLORER_REMOTE_READ_TIMEOUT_MS} ms: ${absolutePath}`);
    }
    recordPerf('explorer.readdir', performance.now() - startedAt);
    return outcome.entries;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
};

const getExplorerDriveRoots = async (): Promise<ExplorerDirectoryEntry[]> => {
  if (process.platform !== 'win32') {
    return [{ name: '/', path: '/', isDirectory: true }];
  }

  // GetLogicalDrives/GetDriveType only read Windows drive metadata. Do not stat
  // or enumerate the roots here: mapped offline drives must never delay the tree.
  const psScript = [
    '$source = \'using System; using System.Runtime.InteropServices; public static class AllusionNativeDrives { [DllImport("kernel32.dll", SetLastError=true)] public static extern uint GetLogicalDrives(); [DllImport("kernel32.dll", CharSet=CharSet.Unicode, EntryPoint="GetDriveTypeW", ExactSpelling=true)] public static extern uint GetDriveType(string rootPath); }\'',
    '$null = Add-Type -TypeDefinition $source',
    '$bits = [AllusionNativeDrives]::GetLogicalDrives()',
    '$drives = @(); for ($index = 0; $index -lt 26; $index++) { if ($bits -band (1 -shl $index)) { $path = ([char](65 + $index)).ToString() + ":\\"; $drives += [pscustomobject]@{ Path=$path; Type=[AllusionNativeDrives]::GetDriveType($path) } } }',
    'ConvertTo-Json -InputObject $drives -Compress',
  ].join('; ');

  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { windowsHide: true, timeout: 3000, maxBuffer: 64 * 1024 },
        (error, output) => (error ? reject(error) : resolve(output)),
      );
    });
    const parsed = JSON.parse(stdout.trim() || '[]');
    const drives: Array<{ Path: string; Type: number }> = Array.isArray(parsed)
      ? parsed
      : parsed
        ? [parsed]
        : [];
    explorerRemoteDriveLetters.clear();
    return drives
      .filter((drive) => typeof drive.Path === 'string' && drive.Path.length > 0)
      .map((drive) => {
        const letter = drive.Path.slice(0, 1).toUpperCase();
        if (drive.Type === 4) explorerRemoteDriveLetters.add(letter);
        return { name: drive.Path, path: drive.Path, isDirectory: true };
      });
  } catch (error) {
    console.warn('Could not enumerate Windows drive roots for Explorer', error);
    return [];
  }
};

// Keep application data together in a predictable location.
// - Development: Data beside the project files.
// - Portable build: Data beside the executable.
// - Installed build: preserve the existing per-user Allusion data directory.
const portablePath = process.env.PORTABLE_EXECUTABLE_DIR as string | undefined;
const legacyUserDataPath = portablePath
  ? path.join(portablePath, 'Allusion')
  : path.join(app.getPath('appData'), 'Allusion');
const targetUserDataPath = portablePath
  ? path.join(portablePath, 'Data')
  : IS_DEV
    ? path.join(app.getAppPath(), 'Data')
    : legacyUserDataPath;

let userDataPath = targetUserDataPath;
let targetDataDirectoryIsEmpty = false;
try {
  targetDataDirectoryIsEmpty =
    fse.pathExistsSync(targetUserDataPath) &&
    fse.statSync(targetUserDataPath).isDirectory() &&
    fse.readdirSync(targetUserDataPath).length === 0;
} catch (error) {
  console.warn('Could not inspect the target Data directory before migration.', error);
}
if (
  targetUserDataPath !== legacyUserDataPath &&
  (!fse.pathExistsSync(targetUserDataPath) || targetDataDirectoryIsEmpty)
) {
  try {
    if (fse.pathExistsSync(legacyUserDataPath)) {
      console.info('Migrating existing Allusion data to:', targetUserDataPath);
      fse.copySync(legacyUserDataPath, targetUserDataPath);
    }
  } catch (error) {
    // Never start with a new empty database if the existing data could not be copied.
    console.error('Could not migrate existing Allusion data. Keeping the legacy data path.', error);
    try {
      fse.removeSync(targetUserDataPath);
    } catch (cleanupError) {
      console.error('Could not remove incomplete Data directory', cleanupError);
    }
    userDataPath = legacyUserDataPath;
  }
}

app.setPath('userData', userDataPath);
app.setPath('sessionData', userDataPath);

const basePath = app.getPath('userData');
const preferencesFilePath = path.join(basePath, 'preferences.json');
const windowStateFilePath = path.join(basePath, 'windowState.json');

type PreferencesFile = {
  checkForUpdatesOnStartup?: boolean;
};
let preferences: PreferencesFile = {};
const updatePreferences = (prefs: PreferencesFile) => {
  preferences = prefs;
  fse.writeJSONSync(preferencesFilePath, prefs);
};

let mainWindow: BrowserWindow | null = null;
let previewWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let clipServer: ClipServer | null = null;

function initialize() {
  console.log('Initializing Allusion Extended...');

  // Disable spellchecker languages and block any download requests for spellcheck dictionaries *.bdic
  // TODO: Currently there are no spellchecker enhanced features implemented, like contextual menu
  // options or configurations, and it becomes annoying for users who use multiple languages or words not in the dictionary.
  // Maybe in the future it would be nice to have those features and allow configuring the spellchecker.
  session.defaultSession.setSpellCheckerLanguages([]);
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (details.url.includes('.bdic')) {
      return callback({ cancel: true });
    }
    callback({});
  });

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (details.responseHeaders === undefined) {
      callback({});
    } else {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Cross-Origin-Opener-Policy': ['same-origin'],
          'Cross-Origin-Embedder-Policy': ['require-corp'],
        },
      });
    }
  });

  createWindow();
  // TODO: During DB backup import, initializing a second window at the same time
  // will access the database and prevent the DB file from being removed when
  // importing a backup at startup. In the future, we could implement a preview
  // initialization that doesn't cause this conflict.
  // The preview window can safely be initialized at any time after the main
  // window initialization has completed.
  //createPreviewWindow();

  // Initialize preferences file and its consequences
  try {
    if (!fse.pathExistsSync(basePath)) {
      fse.mkdirSync(basePath);
    }
    try {
      preferences = fse.readJSONSync(preferencesFilePath);
    } catch (e) {
      // Auto update enabled by default
      preferences = { checkForUpdatesOnStartup: true };
    }
    if (preferences.checkForUpdatesOnStartup) {
      autoUpdater.checkForUpdates();
    }
  } catch (e) {
    console.error(e);
  }
}

function createWindow() {
  // Remember window size and position
  const previousWindowState = getPreviousWindowState();

  const mainOptions: BrowserWindowConstructorOptions = {
    titleBarStyle: 'hidden',
    // Disable native frame: we use a custom titlebar for all platforms: a unique one for MacOS, and one for windows/linux
    frame: false,
    webPreferences: {
      nodeIntegration: true,
      nodeIntegrationInWorker: true,
      nodeIntegrationInSubFrames: true,
      contextIsolation: false,
      spellcheck: false,
    },
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    icon: `${__dirname}/${AppIcon}`,
    // Should be same as body background: Only for split second before css is loaded
    backgroundColor: '#1c1e23',
    title: 'Allusion Extended',
    show: false, // only show once initial loading is finished
    ...previousWindowState,
  };

  // Create the browser window.
  mainWindow = new BrowserWindow(mainOptions);
  mainWindow.on('ready-to-show', () => mainWindow?.show());

  // Customize new window opening
  // https://www.electronjs.org/docs/api/window-open
  mainWindow.webContents.setWindowOpenHandler(({ frameName }) => {
    if (mainWindow === null || mainWindow.isDestroyed()) {
      return { action: 'deny' };
    }

    const WINDOW_TITLES: { [key: string]: string } = {
      settings: 'Settings',
      'help-center': 'Help Center',
      about: 'About',
    };

    if (!(frameName in WINDOW_TITLES)) {
      return { action: 'deny' };
    }

    // Open window on same display as main window
    const targetDisplay = getMainWindowDisplay();
    const bounds: Rectangle = { width: 680, height: 480, x: 0, y: 0 };
    bounds.x = targetDisplay.bounds.x + bounds.width / 2;
    bounds.y = targetDisplay.bounds.y + bounds.height / 2;

    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        ...bounds,
        icon: `${__dirname}/${AppIcon}`,
        // Should be same as body background: Only for split second before css is loaded
        backgroundColor: '#1c1e23',
        parent: mainWindow,
        title: `${WINDOW_TITLES[frameName]} • Allusion Extended`,
        frame: true,
        titleBarStyle: 'default',
      },
    };
  });

  mainWindow.webContents.on('did-create-window', (childWindow) => {
    if (mainWindow === null || mainWindow.isDestroyed()) {
      return;
    }

    childWindow.center(); // "center" in additionalOptions doesn't work :/
    childWindow.setMenu(null); // no toolbar needed

    // DevTools stay closed by default; use F12 to open them manually.

    mainWindow.webContents.once('will-navigate', () => {
      if (!childWindow.isDestroyed()) {
        childWindow.close(); // close when main window is reloaded
      }
    });
  });

  mainWindow.addListener('enter-full-screen', () => {
    if (mainWindow !== null) {
      MainMessenger.fullscreenChanged(mainWindow.webContents, true);
    }
  });

  mainWindow.addListener('leave-full-screen', () => {
    if (mainWindow !== null) {
      MainMessenger.fullscreenChanged(mainWindow.webContents, false);
    }
  });

  mainWindow.addListener('resize', saveWindowState);
  mainWindow.addListener('move', saveWindowState);
  mainWindow.addListener('unmaximize', saveWindowState);
  mainWindow.addListener('maximize', saveWindowState);

  let menu = null;

  // Mac App menu - used for styling so shortcuts work
  // https://livebook.manning.com/book/cross-platform-desktop-applications/chapter-9/78

  // Create our menu entries so that we can use MAC shortcuts
  const menuBar: Electron.MenuItemConstructorOptions[] = [];

  menuBar.push({
    label: 'Allusion Extended',
    submenu: [
      { role: 'about' },
      { type: 'separator' },
      { role: 'services', submenu: [] },
      { type: 'separator' },
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      { type: 'separator' },
      {
        label: 'Quit',
        accelerator: 'Command+Q',
        click: () => app.quit(),
      },
    ],
  });

  menuBar.push({
    label: 'Edit',
    submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }],
  });

  menuBar.push({
    label: 'View',
    submenu: [
      {
        label: 'Reload',
        accelerator: 'CommandOrControl+R',
        click: forceRelaunch,
      },
      {
        label: 'Refresh',
        accelerator: 'F5',
        click: (_, win) => (win ? MainMessenger.f5Reload(win.webContents, true) : undefined),
      },
      { role: 'toggleDevTools', accelerator: 'F12' },
      { type: 'separator' },
      {
        label: 'Actual Size',
        accelerator: 'CommandOrControl+0',
        click: (_, browserWindow) => {
          if (browserWindow) {
            MainMessenger.setZoomFactor(browserWindow.webContents, 1);
          }
        },
      },
      {
        label: 'Zoom In',
        // TODO: Fix by using custom solution...
        accelerator: 'CommandOrControl+=',
        click: (_, browserWindow) => {
          if (browserWindow !== undefined) {
            MainMessenger.setZoomFactor(
              browserWindow.webContents,
              Math.min(browserWindow.webContents.zoomFactor + 0.1, MAX_ZOOM_FACTOR),
            );
          }
        },
      },
      {
        label: 'Zoom Out',
        accelerator: 'CommandOrControl+-',
        click: (_, browserWindow) => {
          if (browserWindow !== undefined) {
            MainMessenger.setZoomFactor(
              browserWindow.webContents,
              Math.max(browserWindow.webContents.zoomFactor - 0.1, MIN_ZOOM_FACTOR),
            );
          }
        },
      },
      { type: 'separator' },
      { role: 'togglefullscreen' },
    ],
  });

  menu = Menu.buildFromTemplate(menuBar);

  Menu.setApplicationMenu(menu);

  // and load the index.html of the app.
  mainWindow.loadURL(`file://${__dirname}/index.html`);

  // then maximize the window if it was previously
  if (previousWindowState.isMaximized) {
    mainWindow.maximize();
  }

  // DevTools stay closed by default; F12 toggles them through the View menu.

  // Emitted when the window is closed.
  mainWindow.on('closed', () => {
    // Dereference the window object, usually you would store windows
    // in an array if your app supports multi windows, this is the time
    // when you should delete the corresponding element.
    mainWindow = null;
    if (previewWindow !== null && !previewWindow.isDestroyed()) {
      previewWindow.close();
    }
  });

  mainWindow.on('maximize', () => {
    if (mainWindow !== null) {
      MainMessenger.maximize(mainWindow.webContents);
    }
  });

  mainWindow.on('unmaximize', () => {
    if (mainWindow !== null) {
      MainMessenger.unmaximize(mainWindow.webContents);
    }
  });

  mainWindow.addListener(
    'focus',
    () => mainWindow !== null && MainMessenger.focus(mainWindow.webContents),
  );

  mainWindow.addListener(
    'blur',
    () => mainWindow !== null && MainMessenger.blur(mainWindow.webContents),
  );

  if (clipServer === null) {
    clipServer = new ClipServer(importExternalImage, addTagsToFile, getTags);
  }

  // System tray icon: Always show on Mac, or other platforms when the app is running in the background
  // Useful for browser extension, so it will work even when the window is closed
  if (IS_MAC || clipServer.isRunInBackgroundEnabled()) {
    createTrayMenu();
  }

  // Import images that were added while the window was closed
  MainMessenger.onceInitialized().then(async () => {
    if (clipServer === null || mainWindow === null) {
      return;
    }
    const importItems = await clipServer.getImportQueue();
    await Promise.all(importItems.map(importExternalImage));
    clipServer.clearImportQueue();
  });
}

function createPreviewWindow() {
  // Get display where main window is located
  const display = getMainWindowDisplay();

  // preview window is is sized relative to screen resolution by default
  const bounds: Rectangle = {
    width: (display.size.width * 3) / 4,
    height: (display.size.height * 3) / 4,
    x: display.bounds.x + display.bounds.width / 8,
    y: display.bounds.y + display.bounds.height / 8,
  };

  previewWindow = new BrowserWindow({
    webPreferences: {
      nodeIntegration: true,
      nodeIntegrationInWorker: true,
      contextIsolation: false,
    },
    minWidth: 224,
    minHeight: 224,
    ...bounds,
    icon: `${__dirname}/${AppIcon}`,
    // Should be same as body background: Only for split second before css is loaded
    backgroundColor: '#14181a',
    title: 'Allusion Extended Quick View',
    show: false, // invis by default
  });
  previewWindow.setMenuBarVisibility(false);
  previewWindow.loadURL(`file://${__dirname}/index.html?preview=true`);
  previewWindow.on('close', (e) => {
    // Prevent close, hide the window instead, for faster launch next time
    if (mainWindow !== null) {
      e.preventDefault();
      MainMessenger.sendClosedPreviewWindow(mainWindow.webContents);
      mainWindow.focus();
    }
    if (previewWindow !== null) {
      previewWindow.hide();
    }
  });
  return previewWindow;
}

function createTrayMenu() {
  if (tray === null || tray.isDestroyed()) {
    const onTrayClick = () =>
      mainWindow === null || mainWindow.isDestroyed() ? initialize() : mainWindow.focus();

    tray = new Tray(`${__dirname}/${IS_MAC ? TrayIconMac : TrayIcon}`);
    const trayMenu = Menu.buildFromTemplate([
      {
        label: 'Open',
        type: 'normal',
        click: onTrayClick,
      },
      {
        label: 'Quit',
        click: () => app.quit(),
      },
    ]);
    tray.setContextMenu(trayMenu);
    tray.setToolTip('Allusion Extended - Your Visual Library');
    tray.on('click', onTrayClick);
  }
}

// Quit when all windows are closed.
app.on('window-all-closed', () => {
  if (clipServer === null || !clipServer.isRunInBackgroundEnabled()) {
    // On OS X it is common for applications and their menu bar
    // to stay active until the user quits explicitly with Cmd + Q
    if (process.platform !== 'darwin') {
      app.quit();
    }
  }
});

// Ensure only a single instance of Allusion Extended can be open
// https://www.electronjs.org/docs/api/app#apprequestsingleinstancelock
const HAS_INSTANCE_LOCK = app.requestSingleInstanceLock();
if (!HAS_INSTANCE_LOCK) {
  console.log('Another instance of Allusion Extended is already running');
  app.quit();
} else {
  app.on('second-instance', () => {
    // Someone tried to run a second instance, we should focus our window.
    if (mainWindow === null || mainWindow.isDestroyed()) {
      // In case there is no main window (could be running in background): re-initialize
      initialize();
    } else {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });
  // Enable manual garbage collector
  app.commandLine.appendSwitch('js-flags', '--expose-gc');

  // Only initialize window if no other instance is already running:
  // This method will be called when Electron has finished
  // initialization and is ready to create browser windows.
  // Some APIs can only be used after this event occurs.
  app.whenReady().then(initialize);
}

app.on('activate', () => {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (mainWindow === null) {
    createWindow();
  }
});

// Auto-updates: using electron-builders autoUpdater: https://www.electron.build/auto-update#quick-setup-guide
// How it should go:
// - Auto check for updates on startup (toggleable in settings) -> show toast message if update available
// - Option to check for updates in settings
// - Only download and install when user agrees
autoUpdater.autoDownload = false;
let hasCheckedForUpdateOnStartup = false;
if (IS_DEV) {
  autoUpdater.updateConfigPath = path.join(__dirname, '..', 'dev-app-update.yml');
}

autoUpdater.on('error', (error) => {
  // Don't show error messages on startup
  if (!hasCheckedForUpdateOnStartup) {
    hasCheckedForUpdateOnStartup = true;
    console.error('Auto-update error', error);
    return;
  }

  let errorMsg: string = (error.stack || error).toString() || 'Reason unknown, try again later.';

  // In case of no network connection...
  if (errorMsg.includes('INTERNET_DISCONNECTED')) {
    // This error occured during a manual update check from the user, show a friendlier message
    errorMsg = 'There seems to be an issue with your internet connection.';
  }
  dialog.showErrorBox('Auto-update error: ', errorMsg);
  hasCheckedForUpdateOnStartup = true;
});

autoUpdater.on('update-available', async (info: UpdateInfo) => {
  if (mainWindow === null || mainWindow.isDestroyed()) {
    return;
  }

  const message = `Update available: ${
    info.releaseName || info.version
  }:\nDo you wish to update now?`;
  // info.releaseNotes attribute is HTML, could show that in renderer at some point

  const dialogResult = await dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Found Updates',
    message,
    buttons: ['Yes', 'No', 'Open release page'],
  });

  if (dialogResult.response === 0) {
    autoUpdater.downloadUpdate();
  } else if (dialogResult.response === 2) {
    shell.openExternal('https://github.com/arfx/AllusionPlus/releases/latest');
  }
});

autoUpdater.on('update-not-available', () => {
  if (!hasCheckedForUpdateOnStartup) {
    // don't show a dialog if the update check was triggered automatically on start-up
    hasCheckedForUpdateOnStartup = true;
    return;
  }
  // Could also show this as a toast!
  if (mainWindow === null || mainWindow.isDestroyed()) {
    return;
  }
  dialog.showMessageBox(mainWindow, {
    title: 'No Update Available',
    message: `Current version is up-to-date (v${getVersion()})!`,
  });
});

autoUpdater.on('update-downloaded', async () => {
  if (mainWindow !== null && !mainWindow.isDestroyed()) {
    mainWindow.setProgressBar(10); // indeterminate mode until application is restarted
  }
  await dialog.showMessageBox({
    title: 'Install Updates',
    message: 'Updates downloaded, Allusion Extended will restart...', 
  });
  setImmediate(() => autoUpdater.quitAndInstall());
});

// Show the auto-update download progress in the task bar
autoUpdater.on('download-progress', (progressObj: { percent: number }) => {
  if (mainWindow === null || mainWindow.isDestroyed()) {
    return;
  }
  if (tray && !tray.isDestroyed()) {
    tray.setToolTip(`Allusion Extended - Downloading update ${progressObj.percent.toFixed(0)}%`);
  }
  // TODO: could also do this for other tasks (e.g. importing folders)
  mainWindow.setProgressBar(progressObj.percent / 100);
});

// Handling uncaught exceptions:
process.on('uncaughtException', async (error) => {
  console.error('Uncaught exception', error);

  const errorMessage = `An unexpected error occurred. Please file a bug report if you think this needs fixing!\n${
    error.stack?.includes(error.message) ? '' : `${error.name}: ${error.message.slice(0, 200)}\n`
  }\n${error.stack?.slice(0, 300)}`;

  try {
    if (mainWindow != null && !mainWindow.isDestroyed()) {
      // Show a dialog prompting the user to either restart, continue on or quit
      const dialogResult = await dialog.showMessageBox(mainWindow, {
        type: 'error',
        title: 'Unexpected error',
        message: errorMessage,
        buttons: ['Try to keep running', 'File bug report', 'Restart Allusion Extended', 'Quit Allusion Extended'],
      });
      if (dialogResult.response === 0) {
        // Keep running
      } else if (dialogResult.response === 1) {
        // File bug report
        const encodedBody = encodeURIComponent(
          createBugReport(error.stack || error.name + ': ' + error.message, getVersion()),
        );
        const url = `${githubUrl}/issues/new?body=${encodedBody}`;
        shell.openExternal(url);
      } else if (dialogResult.response === 2) {
        forceRelaunch(); // Restart
      } else if (dialogResult.response === 3) {
        app.exit(0); // Quit
      }
    } else {
      // No main window, show a fallback dialog
      dialog.showErrorBox('Unexpected error', errorMessage);
      app.exit(1);
    }
  } catch (e) {
    console.error('Could not show error dialog', e);
    app.exit(1);
  }
});

//---------------------------------------------------------------------------------//
// Messaging: Sending and receiving messages between the main and renderer process //
//---------------------------------------------------------------------------------//
MainMessenger.onIsClipServerRunning(() => clipServer?.isEnabled() === true);
MainMessenger.onIsRunningInBackground(() => clipServer?.isRunInBackgroundEnabled() === true);

MainMessenger.onSetClipServerEnabled(({ isClipServerRunning }) =>
  clipServer?.setEnabled(isClipServerRunning),
);
MainMessenger.onSetClipServerImportLocation((dir) => clipServer?.setImportLocation(dir));
MainMessenger.onSetRunningInBackground(({ isRunInBackground }) => {
  if (clipServer === null) {
    return;
  }
  clipServer.setRunInBackground(isRunInBackground);
  if (isRunInBackground) {
    createTrayMenu();
  } else if (tray) {
    tray.destroy();
    tray = null;
  }
});

MainMessenger.onStoreFile(({ directory, filenameWithExt, imgBase64 }) =>
  clipServer!.storeImageWithoutImport(directory, filenameWithExt, imgBase64),
);

// Forward files from the main window to the preview window
MainMessenger.onSendPreviewFiles((msg) => {
  // Create preview window if needed, and send the files selected in the primary window
  if (previewWindow === null || previewWindow.isDestroyed()) {
    // The Window object might've been destroyed if it was hidden for too long -> Recreate it
    if (previewWindow?.isDestroyed()) {
      console.warn('Preview window was destroyed! Attemping to recreate...');
    }

    previewWindow = createPreviewWindow();
    MainMessenger.onceInitialized().then(() => {
      if (previewWindow) {
        MainMessenger.sendPreviewFiles(previewWindow.webContents, msg);
        if (!previewWindow.isVisible()) {
          previewWindow.show();
        }
        previewWindow.focus();
      }
    });
  } else {
    MainMessenger.sendPreviewFiles(previewWindow.webContents, msg);
    if (!previewWindow.isVisible()) {
      previewWindow.show();
    }
    previewWindow.focus();
  }
});

// Set native window theme (frame, menu bar)
MainMessenger.onSetTheme((msg) => (nativeTheme.themeSource = msg.theme));

// Fetch the OS thumbnail (QuickLook on macOS, shell thumbnail on Windows) for a file.
// Returns a PNG buffer, or undefined when no preview is available (e.g. on Linux).
MainMessenger.onGetQuickLookThumbnail(async (absolutePath, size) => {
  try {
    const image = await nativeImage.createThumbnailFromPath(absolutePath, {
      width: size,
      height: size,
    });
    if (image.isEmpty()) {
      return undefined;
    }
    return image.toPNG();
  } catch (e) {
    console.error('Could not create QuickLook thumbnail', absolutePath, e);
    return undefined;
  }
});

// Copy actual files to the OS clipboard (so they can be pasted into Finder, etc.).
// macOS uses the NSFilenamesPboardType plist; other platforms fall back to text paths.
MainMessenger.onCopyFilesToClipboard((absolutePaths) => {
  if (absolutePaths.length === 0) {
    return;
  }
  try {
    if (process.platform === 'darwin') {
      const escapeXml = (s: string) =>
        s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const items = absolutePaths.map((p) => `<string>${escapeXml(p)}</string>`).join('');
      const plist =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">' +
        `<plist version="1.0"><array>${items}</array></plist>`;
      clipboard.writeBuffer('NSFilenamesPboardType', Buffer.from(plist, 'utf8'));
    } else {
      clipboard.writeText(absolutePaths.join('\n'));
    }
  } catch (e) {
    console.error('Could not copy files to clipboard', e);
  }
});

// Audio/video files crash `qlmanage -p` on modern macOS (AVKit throws
// "Setting highlightedTimeRanges is not supported in your app."), so those are
// opened in the default app instead. Everything else uses QuickLook.
const QL_UNSUPPORTED_AV = new Set([
  'mp4',
  'mov',
  'webm',
  'ogg',
  'mkv',
  'm4v',
  'avi',
  'mp3',
  'wav',
  'flac',
  'aac',
  'm4a',
  'opus',
  'wma',
]);

// Open files in the macOS QuickLook panel. Returns false on other platforms so the
// renderer can fall back to its in-app preview window.
MainMessenger.onPreviewQuickLook((absolutePaths) => {
  if (process.platform !== 'darwin' || absolutePaths.length === 0) {
    return false;
  }
  try {
    const quickLookPaths: string[] = [];
    for (const filePath of absolutePaths) {
      const ext = path.extname(filePath).slice(1).toLowerCase();
      if (QL_UNSUPPORTED_AV.has(ext)) {
        // QuickLook crashes on AV files here — open in the default player instead.
        shell.openPath(filePath);
      } else {
        quickLookPaths.push(filePath);
      }
    }
    if (quickLookPaths.length > 0) {
      const proc = spawn('qlmanage', ['-p', ...quickLookPaths], {
        detached: true,
        stdio: 'ignore',
      });
      proc.unref();
    }
    return true;
  } catch (e) {
    console.error('Could not open QuickLook preview', e);
    return false;
  }
});

async function tryCreateIcon(
  absolutePath: string,
  method: 'ThumbnailFromPath' | 'FromPath',
  description: string,
) {
  try {
    let icon;
    if (method === 'ThumbnailFromPath') {
      icon = await nativeImage.createThumbnailFromPath(absolutePath, { width: 150, height: 150 });
    } else {
      icon = nativeImage.createFromPath(absolutePath);
    }
    if (icon.isEmpty()) {
      throw new Error('Image is empty');
    }
    icon = icon.resize({ width: 150 });
    return icon;
  } catch (e) {
    console.error(`Could not create ${description}`, e);
    return null;
  }
}

async function getPreviewIcon(absolutePath: string) {
  let icon = await tryCreateIcon(absolutePath, 'ThumbnailFromPath', 'thumbnail drag icon');
  if (!icon) {
    icon = await tryCreateIcon(absolutePath, 'FromPath', 'fallback resized icon');
  }
  if (!icon) {
    const fallbackIconPath = path.join(__dirname, TrayIcon);
    icon = await tryCreateIcon(fallbackIconPath, 'FromPath', 'fallback tray icon');
  }
  return icon || nativeImage.createEmpty();
}

MainMessenger.onDragExport(async (absolutePaths) => {
  if (mainWindow === null || absolutePaths.length === 0) {
    return;
  }
  const previewIcon = await getPreviewIcon(absolutePaths[0]);
  mainWindow.webContents.startDrag({
    file: absolutePaths[0],
    files: absolutePaths,
    // Just show the first image as a thumbnail for now
    // TODO: Show some indication that multiple images are dragged, would be cool to show a stack of the first few of them
    // TODO: The icon doesn't seem to work at all since we upgraded Electron a while back
    icon: previewIcon,
  });
});

MainMessenger.onClearDatabase(forceRelaunch);

MainMessenger.onToggleDevTools(() => mainWindow?.webContents.toggleDevTools());

MainMessenger.onReload((frontEndOnly) =>
  frontEndOnly ? mainWindow?.webContents.reload() : forceRelaunch(),
);

MainMessenger.onOpenDialog(dialog);

MainMessenger.onMessageBox(dialog);

MainMessenger.onMessageBoxSync(dialog);

MainMessenger.onGetPath((path) => app.getPath(path));

MainMessenger.onExplorerReadDirectory(async (absolutePath, enabledExtensions, _forceRefresh = false, requestStartedAt = performance.now()) => {
  if (absolutePath === '::allusion-explorer-computer::') {
    const startedAt = performance.now();
    const roots = await getExplorerDriveRoots();
    recordPerf('explorer.computerDrives', performance.now() - startedAt);
    return roots;
  }
  if (typeof absolutePath !== 'string' || absolutePath.length === 0 || !path.isAbsolute(absolutePath)) {
    throw new Error('Explorer requires an absolute directory path.');
  }

  const readStartedAt = performance.now();
  const entries = await readExplorerDirents(absolutePath).catch((error) => {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES') {
      recordPerfEvent('explorer.read', 'permissionSkips');
      return [] as import('fs').Dirent[];
    }
    throw error;
  });
  recordPerf('explorer.directoryRead', performance.now() - readStartedAt, {
    thresholdMs: 1000,
    detail: `path=${absolutePath} entries=${entries.length} queueWaitMs=${(readStartedAt - requestStartedAt).toFixed(1)}`,
  });

  const sortStartedAt = performance.now();
  const enabledExtensionSet = new Set((enabledExtensions ?? []).map((extension) => String(extension).toLowerCase().replace(/^\./, '')));
  const result = entries
    .filter((entry) => (entry.isDirectory() || entry.isFile()) &&
      !(entry.isDirectory() && EXPLORER_IGNORED_DIRECTORIES.has(entry.name.toLocaleLowerCase())) &&
      (entry.isDirectory() || (path.extname(entry.name).length > 1 && enabledExtensionSet.has(path.extname(entry.name).slice(1).toLowerCase()))))
    .map((entry) => ({
      name: entry.name,
      path: path.join(absolutePath, entry.name),
      isDirectory: entry.isDirectory(),
    }))
    .sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
  recordPerf('explorer.sort', performance.now() - sortStartedAt);
  return result;
});

MainMessenger.onExplorerScanFiles(async (selectedPath, recursive, scanId, sender, scanRequestStartedAt, enabledExtensions) => {
  const scanStartedAt = performance.now();
  if (recursive) activeRecursiveExplorerPaths.add(selectedPath);
  const queue: string[] = [selectedPath];
  let queueIndex = 0;
  let activeWorkers = 0;
  const visited = new Set<string>();
  const chunk: string[] = [];
  let scannedDirectories = 0;
  let scannedFiles = 0;
  let skippedPermissionErrors = 0;
  let failedDirectories = 0;
  const normalizeKey = (value: string) =>
    process.platform === 'win32' ? value.toLocaleLowerCase() : value;
  visited.add(normalizeKey(selectedPath));
  const enabledExtensionSet = new Set((enabledExtensions ?? []).map((extension) => String(extension).toLowerCase().replace(/^\./, '')));

  const flushChunk = () => {
    if (chunk.length && !MainMessenger.isExplorerScanCancelled(scanId)) {
      MainMessenger.sendExplorerScanChunk(sender, { scanId, paths: chunk.splice(0, chunk.length) });
    }
  };

  const worker = async () => {
    while (!MainMessenger.isExplorerScanCancelled(scanId)) {
      const directory = queueIndex < queue.length ? queue[queueIndex++] : undefined;
      if (!directory) {
        // Another worker may still be reading a directory and enqueueing children.
        if (activeWorkers === 0) return;
        await new Promise((resolve) => setTimeout(resolve, 5));
        continue;
      }

      activeWorkers++;
      try {
        let entries: import('fs').Dirent[];
        try {
          entries = await readExplorerDirents(directory);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'EPERM' || code === 'EACCES') {
            skippedPermissionErrors++;
            recordPerfEvent('explorer.scan', 'permissionSkips');
            continue;
          }
          if (isRemoteExplorerPath(directory) && /did not respond within/i.test(String(error))) {
            failedDirectories++;
            continue;
          }
          throw error;
        }

        scannedDirectories++;
        for (const entry of entries) {
          if (MainMessenger.isExplorerScanCancelled(scanId)) break;
          if (entry.isDirectory()) {
            if (!recursive || EXPLORER_IGNORED_DIRECTORIES.has(entry.name.toLocaleLowerCase())) continue;
            const childPath = path.join(directory, entry.name);
            const key = normalizeKey(childPath);
            if (!visited.has(key)) {
              visited.add(key);
              queue.push(childPath);
            }
          } else if (entry.isFile()) {
            const extension = path.extname(entry.name).slice(1).toLowerCase();
            if (!extension || !enabledExtensionSet.has(extension)) continue;
            chunk.push(path.join(directory, entry.name));
            scannedFiles++;
            if (chunk.length >= EXPLORER_CHUNK_SIZE) flushChunk();
          }
        }
      } finally {
        activeWorkers--;
      }
    }
  };

  try {
    if (typeof selectedPath !== 'string' || !path.isAbsolute(selectedPath)) {
      throw new Error('Explorer scan requires an absolute directory path.');
    }
    const workerCount = recursive && !isRemoteExplorerPath(selectedPath) ? 4 : 1;
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    flushChunk();
    if (!MainMessenger.isExplorerScanCancelled(scanId)) {
      recordPerf('explorer.scanTotal', performance.now() - scanStartedAt);
      writePerfLine(`[perf] explorer.scan path=${selectedPath} recursive=${recursive} directories=${scannedDirectories} files=${scannedFiles} permissionSkips=${skippedPermissionErrors} failedDirectories=${failedDirectories} totalMs=${(performance.now() - scanStartedAt).toFixed(1)} requestWaitMs=${(scanStartedAt - scanRequestStartedAt).toFixed(1)}`);
      MainMessenger.sendExplorerScanChunk(sender, { scanId, done: true });
    }
  } catch (error) {
    MainMessenger.sendExplorerScanChunk(sender, {
      scanId,
      done: true,
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    activeRecursiveExplorerPaths.delete(selectedPath);
    MainMessenger.finishExplorerScan(scanId);
  }
});


MainMessenger.onTrashFile((absolutePath) => shell.trashItem(absolutePath));

MainMessenger.onIsFullScreen(() => mainWindow?.isFullScreen() ?? false);

MainMessenger.onSetFullScreen((isFullScreen) => mainWindow?.setFullScreen(isFullScreen));

MainMessenger.onGetZoomFactor(() => mainWindow?.webContents.zoomFactor ?? 1);

MainMessenger.onSetZoomFactor((factor) => {
  if (mainWindow !== null) {
    const zoom = Math.max(MIN_ZOOM_FACTOR, Math.min(factor, MAX_ZOOM_FACTOR));
    mainWindow.webContents.setZoomFactor(zoom);
  }
});

MainMessenger.onWindowSystemButtonPressed((button: WindowSystemButtonPress) => {
  if (mainWindow !== null) {
    switch (button) {
      case WindowSystemButtonPress.Close:
        mainWindow.close();
        break;

      case WindowSystemButtonPress.Maximize:
        mainWindow.maximize();
        break;

      case WindowSystemButtonPress.Minimize:
        mainWindow.minimize();
        break;

      case WindowSystemButtonPress.Restore:
        mainWindow.restore();
        break;

      default:
        break;
    }
  }
});

MainMessenger.onIsMaximized(() => mainWindow?.isMaximized() ?? false);

MainMessenger.onGetVersion(getVersion);

MainMessenger.onCheckForUpdates(() => autoUpdater.checkForUpdates());

MainMessenger.onToggleCheckUpdatesOnStartup(() => {
  updatePreferences({
    ...preferences,
    checkForUpdatesOnStartup: !preferences.checkForUpdatesOnStartup,
  });
});

MainMessenger.onIsCheckUpdatesOnStartupEnabled(() => preferences.checkForUpdatesOnStartup === true);

// Helper functions and variables/constants

const MIN_ZOOM_FACTOR = 0.5;
const MAX_ZOOM_FACTOR = 2;
const MIN_WINDOW_WIDTH = 240;
const MIN_WINDOW_HEIGHT = 64;

function getMainWindowDisplay() {
  if (mainWindow !== null) {
    const winBounds = mainWindow.getBounds();
    return screen.getDisplayNearestPoint({
      x: winBounds.x + winBounds.width / 2,
      y: winBounds.y + winBounds.height / 2,
    });
  }
  return screen.getPrimaryDisplay();
}

// Based on https://github.com/electron/electron/issues/526
function getPreviousWindowState(): Electron.Rectangle & { isMaximized?: boolean } {
  const options: Electron.Rectangle & { isMaximized?: boolean } = {
    x: 0,
    y: 0,
    width: MIN_WINDOW_WIDTH,
    height: MIN_WINDOW_HEIGHT,
  };
  try {
    const state = fse.readJSONSync(windowStateFilePath);
    state.x = Number(state.x);
    state.y = Number(state.y);
    state.width = Number(state.width);
    state.height = Number(state.height);
    state.isMaximized = Boolean(state.isMaximized);

    const area = screen.getDisplayMatching(state).workArea;
    // If the saved position still valid (the window is entirely inside the display area), use it.
    if (
      state.x >= area.x &&
      state.y >= area.y &&
      state.x + state.width <= area.x + area.width &&
      state.y + state.height <= area.y + area.height
    ) {
      options.x = state.x;
      options.y = state.y;
    }
    // If the saved size is still valid, use it.
    if (state.width <= area.width || state.height <= area.height) {
      options.width = state.width;
      options.height = state.height;
    }
    options.isMaximized = state.isMaximized;
  } catch (e) {
    console.error('Could not read window state file!', e);
    // Fallback to primary display screen size
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    options.width = width;
    options.height = height;
  }
  return options;
}

// Save window position and bounds: https://github.com/electron/electron/issues/526
let saveBoundsTimeout: ReturnType<typeof setTimeout> | null = null;
function saveWindowState() {
  if (saveBoundsTimeout) {
    clearTimeout(saveBoundsTimeout);
  }
  saveBoundsTimeout = setTimeout(() => {
    saveBoundsTimeout = null;
    if (mainWindow !== null) {
      const state = Object.assign(
        { isMaximized: mainWindow.isMaximized() },
        mainWindow.getNormalBounds(),
      );
      fse.writeFileSync(windowStateFilePath, JSON.stringify(state, null, 2));
    }
  }, 1000);
}

function forceRelaunch() {
  app.relaunch();
  app.exit();
}

function getVersion(): string {
  if (IS_DEV) {
    // Weird quirk: it returns the Electron version in dev mode
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('../package.json').version;
  } else {
    return app.getVersion();
  }
}

/** Returns whether main window is open - so whether files can be immediately imported */
async function importExternalImage(item: IImportItem): Promise<boolean> {
  if (mainWindow !== null) {
    MainMessenger.sendImportExternalImage(mainWindow.webContents, { item });
    return true;
  }
  return false;
}

async function addTagsToFile(item: IImportItem): Promise<boolean> {
  if (mainWindow !== null) {
    MainMessenger.sendAddTagsToFile(mainWindow.webContents, { item });
    return true;
  }
  return false;
}

async function getTags(): Promise<TagDTO[]> {
  if (mainWindow !== null) {
    const { tags } = await MainMessenger.getTags(mainWindow.webContents);
    return tags.filter((t) => t.id !== ROOT_TAG_ID);
  }
  return [];
}
