import { observer } from 'mobx-react-lite';
import React, { useCallback, useState } from 'react';
import { RendererMessenger } from 'src/ipc/renderer';
import { Button, Checkbox, IconSet, Toggle } from 'widgets';
import { useStore } from '../../contexts/StoreContext';

// Keep the order aligned with the original Allusion file-format settings.
const BUILT_IN_FORMATS = [
  'gif',
  'png',
  'apng',
  'jpg',
  'jpeg',
  'jfif',
  'webp',
  'avif',
  'tif',
  'tiff',
  'bmp',
  'ico',
  'svg',
  'psd',
  'kra',
  'exr',
  'mp4',
  'webm',
  'ogg',
];

export const ImageFormatPicker = observer(() => {
  const { locationStore, fileStore } = useStore();
  const [input, setInput] = useState('');
  const [removeBlockedFiles, setRemoveBlockedFiles] = useState(true);

  const customFormats = locationStore.managedExtensions
    .filter((item) => !BUILT_IN_FORMATS.includes(item.extension))
    .slice()
    .sort((a, b) => a.extension.localeCompare(b.extension));

  const isBlocked = (extension: string) =>
    locationStore.managedExtensions.find((item) => item.extension === extension)?.blocked ?? false;

  const toggleFormat = (extension: string) => {
    // Built-in formats are enabled by default. Create a managed entry only when
    // the user changes that default; custom formats are managed from creation.
    if (!locationStore.managedExtensions.some((item) => item.extension === extension)) {
      locationStore.addManagedExtension(extension);
    }
    locationStore.toggleManagedExtension(extension);
  };

  const handleAdd = useCallback(() => {
    const normalized = input.trim().toLowerCase().replace(/^\.+/, '');
    if (
      normalized &&
      !BUILT_IN_FORMATS.includes(normalized) &&
      !locationStore.managedExtensions.some((item) => item.extension === normalized)
    ) {
      locationStore.addManagedExtension(normalized);
    }
    setInput('');
  }, [input, locationStore]);

  const handleReset = () => {
    locationStore.managedExtensions.slice().forEach((item) => {
      locationStore.removeManagedExtension(item.extension);
    });
    BUILT_IN_FORMATS.forEach((extension) => locationStore.addManagedExtension(extension));
    // EXR remains disabled by default.
    locationStore.toggleManagedExtension('exr');
    setInput('');
    setRemoveBlockedFiles(true);
  };

  const onSubmit = useCallback(async () => {
    if (removeBlockedFiles) {
      for (const ext of locationStore.blockedExtensions) {
        await fileStore.deleteFilesByExtension(ext);
      }
    }

    locationStore.saveManagedExtensions();
    window.alert('Allusion will restart to load your new preferences.');
    RendererMessenger.reload();
  }, [fileStore, locationStore, removeBlockedFiles]);

  return (
    <>
      <p className="settings-section-description">
        Select the file formats Allusion should discover in your locations. Unchecked formats
        are ignored. Changes take effect after restarting the app.
      </p>

      <div className="file-format-grid">
        {BUILT_IN_FORMATS.map((extension) => (
          <div className="file-format-item" key={extension}>
            <Checkbox
              checked={!isBlocked(extension)}
              onChange={() => toggleFormat(extension)}
            >
              {extension}
            </Checkbox>
          </div>
        ))}
        {customFormats.map((item) => (
          <div className="file-format-item" key={item.extension}>
            <Checkbox
              checked={!item.blocked}
              onChange={() => locationStore.toggleManagedExtension(item.extension)}
            >
              {item.extension}
            </Checkbox>
            <button
              type="button"
              className="file-format-remove"
              aria-label={`Remove .${item.extension}`}
              title={`Remove .${item.extension}`}
              onClick={() => locationStore.removeManagedExtension(item.extension)}
            >
              ×
            </button>
          </div>
        ))}
      </div>

      <section className="custom-format-section">
        <h3>Custom File Formats</h3>
        <div className="format-add-row">
          <input
            type="text"
            aria-label="Custom file extension"
            placeholder="e.g. heic, raw, blend"
            value={input}
            onChange={(e) => setInput(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAdd();
              }
            }}
          />
          <Button
            text="Add"
            icon={IconSet.ADD}
            onClick={handleAdd}
            disabled={input.trim() === ''}
          />
        </div>
      </section>

      <Toggle checked={removeBlockedFiles} onChange={setRemoveBlockedFiles}>
        Remove files with disabled file extensions after save
      </Toggle>

      <div className="settings-actions">
        <Button text="Reset" onClick={handleReset} />
        <Button text="Save" styling="filled" onClick={onSubmit} />
      </div>
    </>
  );
});
