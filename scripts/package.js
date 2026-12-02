const { execFileSync, spawnSync } = require('child_process');
const packageJson = require('../package.json');

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function main() {
  const branch = git('branch', '--show-current');
  const commit = git('rev-parse', '--short=7', 'HEAD');
  const productName = (packageJson.build?.productName || packageJson.productName || 'Allusion')
    .replace(/\\s+/g, '-');

  let artifactName;
  if (branch === 'master') {
    artifactName = `${productName}_${packageJson.version}`;
  } else {
    const branchName = (branch || `detached-${commit}`)
      .replace(/[\\/\\\\]+/g, '-')
      .replace(/[^a-zA-Z0-9._-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
    artifactName = `${productName}_${branchName}_${commit}`;
  }

  console.log(`\\nBuilding portable artifact: ${artifactName}.exe\\n`);
  const result = spawnSync('electron-builder', [], {
    stdio: 'inherit',
    env: { ...process.env, PORTABLE_ARTIFACT_NAME: artifactName },
    shell: true,
  });

  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

try {
  main();
} catch (error) {
  console.error('Portable packaging failed:', error.message);
  process.exitCode = 1;
}
