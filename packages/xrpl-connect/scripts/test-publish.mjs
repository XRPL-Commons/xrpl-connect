import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  NPM_REGISTRY,
  PUBLISH_CONFIG,
  PUBLISH_GUARD,
  RELEASE_PACKAGE_NAMES,
  assertCompleteRegistryState,
  assertDocumentedReleaseSpecs,
  assertSafePrepublishRegistryState,
} from './release-policy.mjs';
import { readLocalReleaseConfig } from './publish-release.mjs';
import { run } from './run-command.mjs';
import { verifyConsumerDependencies } from './consumer-dependencies.mjs';

const cliArgs = process.argv.slice(2);
const xrplVersionIndex = cliArgs.indexOf('--xrpl-version');
const xrplVersion = xrplVersionIndex === -1 ? '^5' : cliArgs[xrplVersionIndex + 1];
assert(['^4', '5.0.0', '^5'].includes(xrplVersion), 'Unsupported xrpl compatibility version');
if (xrplVersionIndex !== -1) cliArgs.splice(xrplVersionIndex, 2);
const channelIndex = cliArgs.indexOf('--channel');
const requestedChannel =
  channelIndex === -1 ? process.env.XRPL_RELEASE_CHANNEL : cliArgs[channelIndex + 1];
if (channelIndex !== -1) cliArgs.splice(channelIndex, 2);
const releaseConfig = readLocalReleaseConfig(requestedChannel);
const CANDIDATE_VERSION = releaseConfig.version;
const FRAMEWORK_PEER_RANGE = `^${CANDIDATE_VERSION}`;
const NPM_ORGANIZATION = 'xrpl-commons';
const SUPPORTED_NODE_RANGE = '^20.19.0 || ^22.18.0 || >=24.11.0';
const DOCUMENTED_XRPL_SPEC = 'xrpl@^5';
const DOCUMENTED_INSTALL_PATHS = [
  'README.md',
  'packages/react/README.md',
  'packages/vue/README.md',
  'packages/privy/README.md',
  'examples/react/README.md',
  'examples/vanilla-js/README.md',
  'docs/guide/getting-started.md',
  'docs/guide/frameworks/react.md',
  'docs/guide/frameworks/vue.md',
  'docs/guide/frameworks/nuxt.md',
  'docs/guide/migration-v1.md',
  'docs/guide/social-login.md',
];
const inheritedPnpmConfig = [
  'npm_config_dir',
  'npm_config_peer_dependency_rules',
  'npm_config_recursive',
  'npm_config_verify_deps_before_run',
  'npm_config_catalog',
  'npm_config__jsr_registry',
  'npm_config_overrides',
  'npm_config__cypher_laboratory_registry',
];
const registryRunOptions = {
  env: { npm_config_cache: path.join(os.tmpdir(), 'xrpl-connect-registry-cache') },
  unsetEnv: inheritedPnpmConfig,
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectFolder = path.join(__dirname, '..');
const repositoryRoot = path.join(projectFolder, '..', '..');
const fixturesFolder = path.join(projectFolder, 'tests', 'publish');
const privyFixturesFolder = path.join(repositoryRoot, 'packages', 'privy', 'tests', 'publish');
const reactFixturesFolder = path.join(repositoryRoot, 'packages', 'react', 'tests', 'publish');
const vueFixturesFolder = path.join(repositoryRoot, 'packages', 'vue', 'tests', 'publish');
const candidatePackages = [
  {
    name: 'xrpl-connect',
    folder: path.join(projectFolder, 'dist-publish'),
    requiredFiles: [
      'package.json',
      'README.md',
      'LICENSE',
      'THIRD_PARTY_NOTICES.md',
      'licenses/WALLETCONNECT-COMMUNITY-LICENSE.md',
      'licenses/WALLETCONNECT-MODAL-APACHE-2.0.txt',
      'licenses/CROSSMARK-LICENSE.txt',
      'licenses/XRPL-ISC-LICENSE.txt',
      'licenses/NODE-FORGE-TYPES-MIT-LICENSE.txt',
      'index.d.ts',
      'register.d.ts',
      'types/crossmark/build/src/sdk/index.d.ts',
      'types/crossmark/build/src/crossmark/models/common/tx.d.ts',
      'types/forge.d.ts',
      'xrpl-connect.mjs',
      'xrpl-connect.js',
      'xrpl-connect.umd.js',
      'core.mjs',
      'core.js',
      'ui.mjs',
      'ui.js',
      'register.mjs',
      'register.js',
      'xaman.mjs',
      'xaman.js',
      'crossmark.mjs',
      'crossmark.js',
      'gemwallet.mjs',
      'gemwallet.js',
      'walletconnect.mjs',
      'walletconnect.js',
      'ledger.mjs',
      'ledger.js',
      'xyra.mjs',
      'xyra.js',
      'ghostsig.mjs',
      'ondex.mjs',
      'ghostsig.js',
      'ondex.js',
      'otsu.mjs',
      'otsu.js',
      'metamask-snap.mjs',
      'metamask-snap.js',
    ],
  },
  {
    name: '@xrpl-commons/xrpl-connect-react',
    folder: path.join(repositoryRoot, 'packages', 'react'),
    requiredFiles: [
      'package.json',
      'README.md',
      'LICENSE',
      'dist/index.d.ts',
      'dist/index.d.mts',
      'dist/index.js',
      'dist/index.mjs',
    ],
  },
  {
    name: '@xrpl-commons/xrpl-connect-vue',
    folder: path.join(repositoryRoot, 'packages', 'vue'),
    requiredFiles: [
      'package.json',
      'README.md',
      'LICENSE',
      'dist/index.d.ts',
      'dist/index.d.mts',
      'dist/index.js',
      'dist/index.mjs',
    ],
  },
  {
    name: '@xrpl-commons/xrpl-connect-privy',
    folder: path.join(repositoryRoot, 'packages', 'privy'),
    requiredFiles: [
      'package.json',
      'README.md',
      'LICENSE',
      'dist/index.d.ts',
      'dist/index.d.mts',
      'dist/index.js',
      'dist/index.mjs',
      'dist/testing.d.ts',
      'dist/testing.js',
      'dist/testing.mjs',
    ],
  },
];

assert.deepEqual(
  candidatePackages.map(({ name }) => name),
  RELEASE_PACKAGE_NAMES,
  'Publish verification package order must match the coordinated release policy'
);

for (const { name } of candidatePackages.slice(1)) {
  assert(
    name.startsWith(`@${NPM_ORGANIZATION}/`),
    `${name} is outside the @${NPM_ORGANIZATION} npm organization scope`
  );
}

function parseJson(command, args, options) {
  return JSON.parse(run(command, args, { ...options, capture: true }));
}

function readInstallCommands(markdownPath) {
  return readFileSync(markdownPath, 'utf-8')
    .split(/\r?\n/)
    .map((line) => line.trim().match(/^(?:npm install|pnpm add|yarn add)\s+(.+)$/)?.[1])
    .filter(Boolean)
    .map((dependencies) => dependencies.split(/\s+/));
}

function findInstallCommand(markdownPath, packageName) {
  const command = readInstallCommands(markdownPath).find((dependencies) =>
    dependencies.some(
      (dependency) => dependency === packageName || dependency.startsWith(`${packageName}@`)
    )
  );
  assert(command, `${path.relative(repositoryRoot, markdownPath)} has no ${packageName} install`);
  return command;
}

function verifyDocumentedXrplSpecs() {
  for (const relativePath of DOCUMENTED_INSTALL_PATHS) {
    const markdownPath = path.join(repositoryRoot, relativePath);
    const installCommands = readInstallCommands(markdownPath);
    const xrplSpecs = installCommands
      .flat()
      .filter((dependency) => /^xrpl(?:@.+)?$/.test(dependency));
    assert(xrplSpecs.length > 0, `${relativePath} has no documented xrpl dependency`);
    for (const spec of xrplSpecs) {
      assert.equal(
        spec,
        DOCUMENTED_XRPL_SPEC,
        `${relativePath} does not pin documented xrpl to v5`
      );
    }
    const releaseSpecCount = installCommands.reduce(
      (count, dependencies) =>
        count + assertDocumentedReleaseSpecs(dependencies, releaseConfig, relativePath),
      0
    );
    assert(releaseSpecCount > 0, `${relativePath} has no coordinated release package`);
  }

  console.log(
    `✓ Current install documentation consistently pins xrpl to v5 and the ${releaseConfig.channel} channel`
  );
  return findInstallCommand(
    path.join(repositoryRoot, 'packages', 'react', 'README.md'),
    '@xrpl-commons/xrpl-connect-react'
  );
}

function resolveCandidateSpecs(dependencies, tarballsByName) {
  return dependencies.map((dependency) => {
    const candidate = candidatePackages.find(
      ({ name }) => dependency === name || dependency.startsWith(`${name}@`)
    );
    return candidate ? tarballsByName.get(candidate.name) : dependency;
  });
}

function resolveReactCandidateSpecs(dependencies, tarballsByName, reactMajor) {
  return resolveCandidateSpecs(dependencies, tarballsByName).map((dependency) => {
    if (dependency === DOCUMENTED_XRPL_SPEC) return `xrpl@${xrplVersion}`;
    for (const packageName of ['react', 'react-dom']) {
      if (dependency === packageName || dependency.startsWith(`${packageName}@`)) {
        return `${packageName}@${reactMajor}`;
      }
    }
    return dependency;
  });
}

function writeConsumerManifest(consumerFolder, name) {
  mkdirSync(consumerFolder);
  writeFileSync(
    path.join(consumerFolder, 'package.json'),
    JSON.stringify({ name, private: true, type: 'module' }, null, 2)
  );
}

function verifyInstalledReactMajor(consumerFolder, reactMajor) {
  for (const dependency of ['react', 'react-dom', '@types/react', '@types/react-dom']) {
    const manifest = JSON.parse(
      readFileSync(path.join(consumerFolder, 'node_modules', dependency, 'package.json'), 'utf-8')
    );
    assert.equal(
      manifest.version.split('.')[0],
      String(reactMajor),
      `${dependency}@${manifest.version} does not match the React ${reactMajor} consumer`
    );
  }
  console.log(`✓ React ${reactMajor} consumer uses matching runtime and type-package majors`);
}

function verifyInstalledXrpl(consumerFolder) {
  const { version } = JSON.parse(
    readFileSync(path.join(consumerFolder, 'node_modules', 'xrpl', 'package.json'), 'utf-8')
  );
  if (xrplVersion === '5.0.0') assert.equal(version, '5.0.0');
  else assert.equal(version.split('.')[0], xrplVersion.slice(1));
  console.log(`✓ Consumer resolved xrpl@${version} for ${xrplVersion}`);
}

function copyReactFixtures(consumerFolder) {
  for (const fixture of [
    'runtime-dom.mjs',
    'runtime-ssr.mjs',
    'types-react-esm.mts',
    'types-react-cjs.cts',
    'types-react-jsx.tsx',
    'tsconfig.react.json',
  ]) {
    copyFileSync(path.join(reactFixturesFolder, fixture), path.join(consumerFolder, fixture));
  }
}

function verifyPackedReactConsumer(consumerFolder, reactMajor, tscPath, options) {
  console.log(`→ Type-checking packed React ${reactMajor} ESM, CommonJS, and JSX consumers`);
  run(process.execPath, [tscPath, '--project', 'tsconfig.react.json'], {
    ...options,
    cwd: consumerFolder,
  });
  console.log(`→ Loading packed React ${reactMajor} ESM and CommonJS entries in SSR`);
  run(process.execPath, ['runtime-ssr.mjs'], { ...options, cwd: consumerFolder });
  console.log(`→ Mounting packed React ${reactMajor} connector and verifying callbacks`);
  run(process.execPath, ['runtime-dom.mjs'], { ...options, cwd: consumerFolder });
}

function verifyNpmAccess() {
  const username = run('npm', ['whoami', '--registry', NPM_REGISTRY], {
    ...registryRunOptions,
    capture: true,
  }).trim();
  const members = parseJson(
    'npm',
    ['org', 'ls', NPM_ORGANIZATION, '--json', '--registry', NPM_REGISTRY],
    registryRunOptions
  );
  const isMember = Array.isArray(members)
    ? members.includes(username)
    : Object.prototype.hasOwnProperty.call(members, username);

  assert(isMember, `${username} is not a member of the @${NPM_ORGANIZATION} npm organization`);
  const owners = run('npm', ['owner', 'ls', 'xrpl-connect', '--registry', NPM_REGISTRY], {
    ...registryRunOptions,
    capture: true,
  })
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/, 1)[0])
    .filter(Boolean);
  assert(
    owners.includes(username),
    `${username} is not an owner of the existing unscoped xrpl-connect package`
  );
  console.log(`✓ ${username} can publish first-time packages under @${NPM_ORGANIZATION}`);
  console.log(`✓ ${username} can publish the existing unscoped xrpl-connect package`);
}

function readRegistryTags(packageName) {
  return parseJson(
    'npm',
    ['view', packageName, 'dist-tags', '--json', '--registry', NPM_REGISTRY],
    registryRunOptions
  );
}

function readOptionalRegistryTags(packageName) {
  try {
    return readRegistryTags(packageName);
  } catch (error) {
    if (/\bcode E404\b/.test(error instanceof Error ? error.message : String(error))) return null;
    throw error;
  }
}

function verifyPrepublishRegistryState() {
  const tagsByPackage = Object.fromEntries(
    candidatePackages.map(({ name }) => [name, readOptionalRegistryTags(name)])
  );
  assertSafePrepublishRegistryState(tagsByPackage, releaseConfig);
  console.log(
    `✓ Registry preflight is safe for a fresh or resumed ${releaseConfig.channel} publication`
  );
}

function verifyRegistryTags() {
  const tagsByPackage = Object.fromEntries(
    candidatePackages.map(({ name }) => [name, readRegistryTags(name)])
  );

  assertCompleteRegistryState(tagsByPackage, releaseConfig);
  console.log(`✓ Registry tags expose the coordinated ${releaseConfig.channel} release`);
}

const modes = new Set(cliArgs);
const knownModes = new Set(['--check-access', '--check-prepublish', '--check-registry']);
for (const mode of modes) {
  assert(knownModes.has(mode), `Unknown argument: ${mode}`);
}

if (modes.has('--check-access')) verifyNpmAccess();
if (modes.has('--check-prepublish')) verifyPrepublishRegistryState();
if (modes.has('--check-registry')) verifyRegistryTags();
if (modes.size > 0) process.exit(0);

const documentedReactInstall = verifyDocumentedXrplSpecs();
const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), 'xrpl-connect-publish-'));
const runOptions = {
  env: { npm_config_cache: path.join(temporaryRoot, '.npm-cache') },
  // Package-manager shims can expose workspace dependencies through NODE_PATH.
  unsetEnv: [...inheritedPnpmConfig, 'NODE_PATH'],
};
const publishRunOptions = (tag, registry) => ({
  ...runOptions,
  env: {
    ...runOptions.env,
    npm_config_access: 'public',
    npm_config_registry: registry,
    npm_config_tag: tag,
  },
});

try {
  const tarballsByName = new Map();
  for (const candidate of candidatePackages) {
    const [packMetadata] = parseJson(
      'npm',
      ['pack', '--json', '--pack-destination', temporaryRoot],
      { ...runOptions, cwd: candidate.folder }
    );
    assert.equal(packMetadata.name, candidate.name);
    assert.equal(packMetadata.version, CANDIDATE_VERSION);

    const packedFiles = new Set(packMetadata.files.map((file) => file.path));
    for (const requiredFile of candidate.requiredFiles) {
      assert(packedFiles.has(requiredFile), `${candidate.name} is missing ${requiredFile}`);
    }

    tarballsByName.set(candidate.name, path.join(temporaryRoot, packMetadata.filename));
    console.log(`→ Dry-running ${candidate.name}@${CANDIDATE_VERSION}`);
    run(
      'npm',
      [
        'publish',
        '--dry-run',
        // npm otherwise rejects existing versions before completing the simulation.
        '--force',
        '--json',
        '--tag',
        releaseConfig.publishTag,
        '--access',
        'public',
        '--registry',
        NPM_REGISTRY,
      ],
      {
        ...publishRunOptions(releaseConfig.publishTag, NPM_REGISTRY),
        cwd: candidate.folder,
      }
    );
  }

  const consumerFolder = path.join(temporaryRoot, 'consumer-react-18');
  writeConsumerManifest(consumerFolder, 'xrpl-connect-publish-consumer-react-18');

  run(
    'npm',
    [
      'install',
      '--strict-peer-deps',
      '--legacy-peer-deps=false',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--package-lock=false',
      ...resolveReactCandidateSpecs(documentedReactInstall, tarballsByName, 18),
      tarballsByName.get('@xrpl-commons/xrpl-connect-vue'),
      tarballsByName.get('@xrpl-commons/xrpl-connect-privy'),
      '@types/react@18',
      '@types/react-dom@18',
      'jsdom@^22.1.0',
      'nuxt@4.1.3',
      'rollup@4.62.2',
      'vite@7.1.11',
      'vue@^3.5.22',
      '@vue/server-renderer@^3.5.22',
    ],
    { ...runOptions, cwd: consumerFolder }
  );
  console.log('✓ Candidate install completed with strict peer dependency checks');
  verifyInstalledXrpl(consumerFolder);
  verifyConsumerDependencies(consumerFolder, RELEASE_PACKAGE_NAMES, runOptions);
  verifyInstalledReactMajor(consumerFolder, 18);

  const installedManifests = Object.fromEntries(
    candidatePackages.map(({ name }) => [
      name,
      JSON.parse(
        readFileSync(path.join(consumerFolder, 'node_modules', name, 'package.json'), 'utf-8')
      ),
    ])
  );
  const packedReactInstall = findInstallCommand(
    path.join(consumerFolder, 'node_modules', '@xrpl-commons', 'xrpl-connect-react', 'README.md'),
    '@xrpl-commons/xrpl-connect-react'
  );
  assert.deepEqual(
    packedReactInstall,
    documentedReactInstall,
    'Packed React README changed the verified install command'
  );

  for (const [name, manifest] of Object.entries(installedManifests)) {
    assert.equal(manifest.version, CANDIDATE_VERSION, `${name} has the wrong packed version`);
    assert.deepEqual(manifest.publishConfig, PUBLISH_CONFIG, `${name} has unsafe publish defaults`);
    assert.equal(manifest.scripts?.prepublishOnly, PUBLISH_GUARD, `${name} has no publish guard`);
    assert.deepEqual(
      manifest.engines,
      { node: SUPPORTED_NODE_RANGE },
      `${name} has the wrong Node.js support range`
    );
  }

  const installedUmbrellaFolder = path.join(consumerFolder, 'node_modules', 'xrpl-connect');
  const umbrellaManifest = installedManifests['xrpl-connect'];
  const subpathExports = {
    core: { exportName: 'WalletManager', forbidden: ['XamanAdapter', 'WalletConnectorElement'] },
    ui: {
      exportName: 'WALLET_CONNECTOR_CSS_VARIABLES',
      forbidden: ['WalletManager', 'XamanAdapter'],
    },
    register: { exportName: null, forbidden: ['WalletManager', 'XamanAdapter'] },
    xaman: {
      exportName: 'XamanAdapter',
      forbidden: ['CrossmarkAdapter', 'WalletConnectorElement'],
    },
    crossmark: {
      exportName: 'CrossmarkAdapter',
      forbidden: ['XamanAdapter', 'WalletConnectorElement'],
    },
    gemwallet: {
      exportName: 'GemWalletAdapter',
      forbidden: ['XamanAdapter', 'WalletConnectorElement'],
    },
    walletconnect: {
      exportName: 'WalletConnectAdapter',
      forbidden: ['XamanAdapter', 'WalletConnectorElement'],
    },
    ledger: { exportName: 'LedgerAdapter', forbidden: ['XamanAdapter', 'WalletConnectorElement'] },
    xyra: { exportName: 'XyraAdapter', forbidden: ['XamanAdapter', 'WalletConnectorElement'] },
    ghostsig: {
      exportName: 'GhostsigAdapter',
      forbidden: ['XamanAdapter', 'WalletConnectorElement'],
    },
    ondex: { exportName: 'OndexAdapter', forbidden: ['XamanAdapter', 'WalletConnectorElement'] },
    otsu: { exportName: 'OtsuAdapter', forbidden: ['XamanAdapter', 'WalletConnectorElement'] },
    'metamask-snap': {
      exportName: 'MetaMaskSnapAdapter',
      forbidden: ['XamanAdapter', 'WalletConnectorElement'],
    },
  };
  for (const [name, { exportName, forbidden }] of Object.entries(subpathExports)) {
    assert(umbrellaManifest.exports?.[`./${name}`], `Missing published export ./` + name);
    const esm = await import(pathToFileURL(path.join(installedUmbrellaFolder, `${name}.mjs`)));
    if (exportName) {
      assert(
        name === 'ui' ? esm[exportName] !== undefined : typeof esm[exportName] === 'function',
        `./${name} is missing ${exportName}`
      );
    }
    for (const forbiddenName of forbidden) {
      assert.equal(
        typeof esm[forbiddenName],
        'undefined',
        `./${name} unexpectedly exports ${forbiddenName}`
      );
    }
    const cjs = createRequire(import.meta.url)(path.join(installedUmbrellaFolder, `${name}.js`));
    if (exportName) {
      assert(
        name === 'ui' ? cjs[exportName] !== undefined : typeof cjs[exportName] === 'function',
        `CommonJS ./${name} is missing ${exportName}`
      );
    }
    for (const forbiddenName of forbidden) {
      assert.equal(
        typeof cjs[forbiddenName],
        'undefined',
        `CommonJS ./${name} unexpectedly exports ${forbiddenName}`
      );
    }
  }
  const rootEsm = await import(
    pathToFileURL(path.join(installedUmbrellaFolder, 'xrpl-connect.mjs'))
  );
  const coreEsm = await import(pathToFileURL(path.join(installedUmbrellaFolder, 'core.mjs')));
  const uiEsm = await import(pathToFileURL(path.join(installedUmbrellaFolder, 'ui.mjs')));
  const xamanEsm = await import(pathToFileURL(path.join(installedUmbrellaFolder, 'xaman.mjs')));
  assert.strictEqual(rootEsm.WalletManager, coreEsm.WalletManager);
  assert.strictEqual(rootEsm.XamanAdapter, xamanEsm.XamanAdapter);
  assert.strictEqual(rootEsm.WalletConnectorElement, uiEsm.WalletConnectorElement);
  assert.equal(typeof coreEsm.XamanAdapter, 'undefined');
  const rootCjs = createRequire(import.meta.url)(
    path.join(installedUmbrellaFolder, 'xrpl-connect.js')
  );
  const coreCjs = createRequire(import.meta.url)(path.join(installedUmbrellaFolder, 'core.js'));
  const uiCjs = createRequire(import.meta.url)(path.join(installedUmbrellaFolder, 'ui.js'));
  const xamanCjs = createRequire(import.meta.url)(path.join(installedUmbrellaFolder, 'xaman.js'));
  assert.strictEqual(rootCjs.WalletManager, coreCjs.WalletManager);
  assert.strictEqual(rootCjs.XamanAdapter, xamanCjs.XamanAdapter);
  assert.strictEqual(rootCjs.WalletConnectorElement, uiCjs.WalletConnectorElement);
  assert.equal(typeof coreCjs.XamanAdapter, 'undefined');
  assert.deepEqual(umbrellaManifest.sideEffects, [
    './xrpl-connect.mjs',
    './xrpl-connect.js',
    './ui.mjs',
    './ui.js',
    './register.mjs',
    './register.js',
    './chunks/*.mjs',
    './chunks/*.js',
  ]);
  const thirdPartyNotices = readFileSync(
    path.join(installedUmbrellaFolder, 'THIRD_PARTY_NOTICES.md'),
    'utf-8'
  );
  assert.match(thirdPartyNotices, /Portions © 2025 Reown, Inc\. All Rights Reserved/);
  assert.match(thirdPartyNotices, /@walletconnect\/sign-client@2\.23\.10/);
  assert.match(thirdPartyNotices, /@walletconnect\/modal@2\.7\.0/);

  const walletConnectLicense = readFileSync(
    path.join(installedUmbrellaFolder, 'licenses', 'WALLETCONNECT-COMMUNITY-LICENSE.md'),
    'utf-8'
  );
  assert.match(walletConnectLicense, /WALLETCONNECT COMMUNITY LICENSE AGREEMENT/);
  assert.match(walletConnectLicense, /2\\\. REDISTRIBUTION AND USE/);

  const walletConnectModalLicense = readFileSync(
    path.join(installedUmbrellaFolder, 'licenses', 'WALLETCONNECT-MODAL-APACHE-2.0.txt'),
    'utf-8'
  );
  assert.match(walletConnectModalLicense, /Apache License/);
  assert.match(walletConnectModalLicense, /Version 2\.0, January 2004/);

  for (const [file, expected] of [
    ['CROSSMARK-LICENSE.txt', /GNU GENERAL PUBLIC LICENSE/],
    ['XRPL-ISC-LICENSE.txt', /ISC License/],
    ['NODE-FORGE-TYPES-MIT-LICENSE.txt', /MIT License/],
  ]) {
    assert.match(
      readFileSync(path.join(installedUmbrellaFolder, 'licenses', file), 'utf8'),
      expected
    );
    assert(thirdPartyNotices.includes(file), `Missing third-party notice for ${file}`);
  }
  assert.match(thirdPartyNotices, /@crossmarkio\/typings@0\.0\.6/);
  assert.match(thirdPartyNotices, /@transia\/xrpl@2\.7\.3-alpha\.28/);
  assert.match(thirdPartyNotices, /@types\/node-forge@1\.3\.14/);

  const unresolvedXyraImport =
    /import\s*\(\s*(?:\/\*[\s\S]*?\*\/\s*)?[`'"]@xyrawallet\/sdk[`'"]\s*\)/;
  const optionalChainConstructor = /new\s*\(\s*globalThis\?\.MockedWebSocket\s*\)/;
  const directMockedWebSocketConstructor = /new\s+globalThis\.MockedWebSocket\s*\(/;
  const relativeModuleSpecifier =
    /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)["']([^"']+)["']/g;
  const resolveBundledModule = (sourceFile, specifier) => {
    if (!specifier.startsWith('.')) return undefined;
    const candidate = path.resolve(path.dirname(sourceFile), specifier);
    for (const file of [candidate, `${candidate}.mjs`, `${candidate}.js`]) {
      if (existsSync(file)) return file;
    }
    return undefined;
  };
  const collectReachableModules = (entryFile) => {
    const pending = [entryFile];
    const visited = new Set();
    while (pending.length > 0) {
      const sourceFile = pending.pop();
      if (visited.has(sourceFile)) continue;
      assert(existsSync(sourceFile), `Missing published module ${sourceFile}`);
      visited.add(sourceFile);
      const contents = readFileSync(sourceFile, 'utf-8');
      for (const [, specifier] of contents.matchAll(relativeModuleSpecifier)) {
        const resolved = resolveBundledModule(sourceFile, specifier);
        if (resolved) pending.push(resolved);
      }
    }
    return visited;
  };
  const bundledModuleFiles = readdirSync(installedUmbrellaFolder, { recursive: true }).filter(
    (file) => /\.m?js$/.test(file)
  );
  for (const [format, entry] of [
    ['ESM', 'xrpl-connect.mjs'],
    ['CommonJS', 'xrpl-connect.js'],
  ]) {
    const reachableModules = collectReachableModules(path.join(installedUmbrellaFolder, entry));
    const modernBundle = [...reachableModules]
      .map((sourceFile) => readFileSync(sourceFile, 'utf-8'))
      .join('\n');
    assert.match(
      modernBundle,
      directMockedWebSocketConstructor,
      `${format} shared graph does not contain the guarded direct MockedWebSocket constructor`
    );
  }
  for (const entry of bundledModuleFiles) {
    const contents = readFileSync(path.join(installedUmbrellaFolder, entry), 'utf-8');
    assert.doesNotMatch(
      contents,
      unresolvedXyraImport,
      `${entry} leaves the Xyra SDK as a browser-unresolvable bare import`
    );
    assert.doesNotMatch(
      contents,
      optionalChainConstructor,
      `${entry} contains an optional-chain constructor that consumer builds cannot parse`
    );
  }
  // Consumer bundlers such as Turbopack resolve the dependencies of AMD fallbacks left in
  // bundled UMD modules (crypto-js `define(["./core"], ...)`). Only the UMD wrapper may use AMD.
  for (const entry of bundledModuleFiles) {
    const amdChecks = readFileSync(path.join(installedUmbrellaFolder, entry), 'utf-8').match(
      /\bdefine\.amd\b/g
    );
    assert.equal(
      amdChecks?.length ?? 0,
      entry === 'xrpl-connect.umd.js' ? 1 : 0,
      `${entry} contains a bundled dependency's AMD fallback`
    );
  }
  // Consumer bundlers such as Turbopack resolve the dependencies of AMD fallbacks left in
  // bundled UMD modules (crypto-js `define(["./core"], ...)`). Only the UMD wrapper may use AMD.
  for (const entry of readdirSync(installedUmbrellaFolder).filter((file) => /\.m?js$/.test(file))) {
    const amdChecks = readFileSync(path.join(installedUmbrellaFolder, entry), 'utf-8').match(
      /\bdefine\.amd\b/g
    );
    assert.equal(
      amdChecks?.length ?? 0,
      entry === 'xrpl-connect.umd.js' ? 1 : 0,
      `${entry} contains a bundled dependency's AMD fallback`
    );
  }

  assert.throws(
    () =>
      run(
        'npm',
        [
          'publish',
          '--dry-run',
          '--tag',
          releaseConfig.channel === 'rc' ? 'latest' : 'rc',
          '--access',
          'public',
          '--registry',
          NPM_REGISTRY,
        ],
        {
          ...publishRunOptions(releaseConfig.channel === 'rc' ? 'latest' : 'rc', NPM_REGISTRY),
          capture: true,
          cwd: candidatePackages[0].folder,
        }
      ),
    /Publish requires the version-matched rc\/release tag/
  );
  assert.throws(
    () =>
      run(
        'npm',
        [
          'publish',
          '--dry-run',
          '--tag',
          releaseConfig.publishTag,
          '--access',
          'public',
          '--registry',
          'https://registry.example/',
        ],
        {
          ...publishRunOptions(releaseConfig.publishTag, 'https://registry.example/'),
          capture: true,
          cwd: candidatePackages[0].folder,
        }
      ),
    /Publish requires .*--registry https:\/\/registry\.npmjs\.org\//
  );
  assert.equal(
    installedManifests['@xrpl-commons/xrpl-connect-react'].peerDependencies?.['xrpl-connect'],
    FRAMEWORK_PEER_RANGE
  );
  assert.equal(
    installedManifests['@xrpl-commons/xrpl-connect-vue'].peerDependencies?.['xrpl-connect'],
    FRAMEWORK_PEER_RANGE
  );
  assert.deepEqual(installedManifests['xrpl-connect'].peerDependencies, {
    xrpl: '^3.0.0 || ^4.0.0 || ^5.0.0',
  });
  assert.deepEqual(installedManifests['@xrpl-commons/xrpl-connect-react'].peerDependencies, {
    react: '^18.0.0 || ^19.0.0',
    'react-dom': '^18.0.0 || ^19.0.0',
    xrpl: '^3.0.0 || ^4.0.0 || ^5.0.0',
    'xrpl-connect': FRAMEWORK_PEER_RANGE,
  });
  assert.deepEqual(installedManifests['@xrpl-commons/xrpl-connect-vue'].peerDependencies, {
    vue: '^3.5.0',
    xrpl: '^3.0.0 || ^4.0.0 || ^5.0.0',
    'xrpl-connect': FRAMEWORK_PEER_RANGE,
  });
  assert.deepEqual(installedManifests['@xrpl-commons/xrpl-connect-privy'].peerDependencies, {
    xrpl: '^3.0.0 || ^4.0.0 || ^5.0.0',
    'xrpl-connect': FRAMEWORK_PEER_RANGE,
  });

  assert.equal(
    umbrellaManifest.dependencies?.['@xrpl-commons/xrpl-connect-privy'],
    undefined,
    'Published xrpl-connect must not depend on the optional Privy package'
  );
  for (const dependency of [
    '@walletconnect/types',
    '@xyrawallet/sdk',
    '@types/node',
    'xumm',
    'xumm-oauth2-pkce',
    '@gemwallet/api',
    '@types/chrome',
  ]) {
    assert(
      umbrellaManifest.dependencies?.[dependency],
      `Published xrpl-connect manifest is missing ${dependency}`
    );
  }

  for (const { name } of candidatePackages.slice(1)) {
    const installedFrameworkFolder = path.join(consumerFolder, 'node_modules', name);
    for (const declaration of ['dist/index.d.ts', 'dist/index.d.mts']) {
      const contents = readFileSync(path.join(installedFrameworkFolder, declaration), 'utf-8');
      const declarationCode = contents.replace(/\/\*[\s\S]*?\*\//g, '');
      assert(
        !declarationCode.includes('@xrpl-connect/core'),
        `${name}/${declaration} leaks the development-only @xrpl-connect/core package`
      );
    }
  }

  const fixtures = [
    'runtime-env.cjs',
    'runtime-esm.mjs',
    'runtime-cjs.cjs',
    'runtime-xrpl-compat.mjs',
    'runtime-ssr-esm.mjs',
    'runtime-ssr-cjs.cjs',
    'types-esm.mts',
    'types-cjs.cts',
    'tsconfig.esm.json',
    'tsconfig.cjs.json',
    'nuxt.config.mjs',
  ];
  for (const fixture of fixtures) {
    copyFileSync(path.join(fixturesFolder, fixture), path.join(consumerFolder, fixture));
  }
  const nuxtAppFolder = path.join(consumerFolder, 'app');
  mkdirSync(nuxtAppFolder);
  copyFileSync(path.join(fixturesFolder, 'nuxt-app.vue'), path.join(nuxtAppFolder, 'app.vue'));
  copyReactFixtures(consumerFolder);
  for (const fixture of ['types-vue-esm.mts', 'types-vue-cjs.cts', 'tsconfig.vue.json']) {
    copyFileSync(path.join(vueFixturesFolder, fixture), path.join(consumerFolder, fixture));
  }
  copyFileSync(
    path.join(vueFixturesFolder, 'runtime-ssr.mjs'),
    path.join(consumerFolder, 'vue-runtime-ssr.mjs')
  );

  const tscPath = path.join(repositoryRoot, 'node_modules', 'typescript', 'bin', 'tsc');
  const privyConsumerFolder = path.join(temporaryRoot, 'consumer-privy');
  writeConsumerManifest(privyConsumerFolder, 'xrpl-connect-publish-consumer-privy');
  run(
    'npm',
    [
      'install',
      '--strict-peer-deps',
      '--legacy-peer-deps=false',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--package-lock=false',
      tarballsByName.get('xrpl-connect'),
      tarballsByName.get('@xrpl-commons/xrpl-connect-privy'),
      `xrpl@${xrplVersion}`,
    ],
    { ...runOptions, cwd: privyConsumerFolder }
  );
  verifyInstalledXrpl(privyConsumerFolder);
  verifyConsumerDependencies(
    privyConsumerFolder,
    ['xrpl-connect', '@xrpl-commons/xrpl-connect-privy'],
    runOptions
  );
  for (const fixture of [
    'runtime-ssr-esm.mjs',
    'runtime-ssr-cjs.cjs',
    'types-esm.mts',
    'types-cjs.cts',
    'tsconfig.esm.json',
    'tsconfig.cjs.json',
  ]) {
    copyFileSync(path.join(privyFixturesFolder, fixture), path.join(privyConsumerFolder, fixture));
  }
  console.log('→ Type-checking packed Privy ESM and CommonJS public declarations');
  run(process.execPath, [tscPath, '--project', 'tsconfig.esm.json'], {
    ...runOptions,
    cwd: privyConsumerFolder,
  });
  run(process.execPath, [tscPath, '--project', 'tsconfig.cjs.json'], {
    ...runOptions,
    cwd: privyConsumerFolder,
  });
  console.log('→ Loading packed Privy ESM and CommonJS entries without browser globals');
  run(process.execPath, ['runtime-ssr-esm.mjs'], { ...runOptions, cwd: privyConsumerFolder });
  run(process.execPath, ['runtime-ssr-cjs.cjs'], { ...runOptions, cwd: privyConsumerFolder });

  console.log('→ Type-checking packed ESM consumer');
  run(process.execPath, [tscPath, '--project', 'tsconfig.esm.json'], {
    ...runOptions,
    cwd: consumerFolder,
  });
  console.log('→ Type-checking packed CommonJS consumer');
  run(process.execPath, [tscPath, '--project', 'tsconfig.cjs.json'], {
    ...runOptions,
    cwd: consumerFolder,
  });
  verifyPackedReactConsumer(consumerFolder, 18, tscPath, runOptions);
  copyFileSync(
    path.join(fixturesFolder, 'registration-consumer.mjs'),
    path.join(consumerFolder, 'registration-consumer.mjs')
  );
  console.log('→ Building and executing the optimized focused registration consumer');
  run(process.execPath, ['registration-consumer.mjs'], { ...runOptions, cwd: consumerFolder });

  const react19ConsumerFolder = path.join(temporaryRoot, 'consumer-react-19');
  writeConsumerManifest(react19ConsumerFolder, 'xrpl-connect-publish-consumer-react-19');
  run(
    'npm',
    [
      'install',
      '--strict-peer-deps',
      '--legacy-peer-deps=false',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--package-lock=false',
      ...resolveReactCandidateSpecs(documentedReactInstall, tarballsByName, 19),
      '@types/react@19',
      '@types/react-dom@19',
      'jsdom@^22.1.0',
      'next@16.4.6',
    ],
    { ...runOptions, cwd: react19ConsumerFolder }
  );
  verifyInstalledReactMajor(react19ConsumerFolder, 19);
  verifyInstalledXrpl(react19ConsumerFolder);
  verifyConsumerDependencies(react19ConsumerFolder, RELEASE_PACKAGE_NAMES.slice(0, 2), runOptions);
  copyReactFixtures(react19ConsumerFolder);
  verifyPackedReactConsumer(react19ConsumerFolder, 19, tscPath, runOptions);
  console.log('→ Building packed React and umbrella ESM with Next.js and Turbopack');
  const nextAppFolder = path.join(react19ConsumerFolder, 'app');
  mkdirSync(nextAppFolder);
  for (const page of ['layout', 'page', 'wallet']) {
    copyFileSync(
      path.join(reactFixturesFolder, `next-${page}.jsx`),
      path.join(nextAppFolder, `${page}.jsx`)
    );
  }
  run(
    process.execPath,
    [
      path.join(react19ConsumerFolder, 'node_modules', 'next', 'dist', 'bin', 'next'),
      'build',
      '--turbopack',
    ],
    {
      ...runOptions,
      env: { ...runOptions.env, NEXT_TELEMETRY_DISABLED: '1' },
      cwd: react19ConsumerFolder,
    }
  );

  console.log('→ Type-checking packed Vue ESM and CommonJS consumers');
  run(process.execPath, [tscPath, '--project', 'tsconfig.vue.json'], {
    ...runOptions,
    cwd: consumerFolder,
  });
  console.log('→ Loading packed umbrella ESM without browser globals');
  run(process.execPath, ['runtime-ssr-esm.mjs'], { ...runOptions, cwd: consumerFolder });
  console.log('→ Loading packed umbrella CommonJS without browser globals');
  run(process.execPath, ['runtime-ssr-cjs.cjs'], { ...runOptions, cwd: consumerFolder });
  console.log('→ Loading packed ESM runtime');
  run(process.execPath, ['runtime-esm.mjs'], { ...runOptions, cwd: consumerFolder });
  console.log('→ Loading packed CommonJS runtime');
  run(process.execPath, ['runtime-cjs.cjs'], { ...runOptions, cwd: consumerFolder });
  for (const format of ['esm', 'cjs']) {
    run(process.execPath, ['runtime-xrpl-compat.mjs', format], {
      ...runOptions,
      cwd: consumerFolder,
    });
  }
  console.log('→ Loading packed Vue ESM and CommonJS entries in SSR');
  run(process.execPath, ['vue-runtime-ssr.mjs'], { ...runOptions, cwd: consumerFolder });
  console.log('→ Building packed umbrella ESM with Nuxt and Vite');
  run(
    process.execPath,
    [path.join(consumerFolder, 'node_modules', 'nuxt', 'bin', 'nuxt.mjs'), 'build'],
    {
      ...runOptions,
      env: { ...runOptions.env, NUXT_TELEMETRY_DISABLED: '1' },
      cwd: consumerFolder,
    }
  );

  console.log(
    '✓ Packed candidates passed manifest, publish, peer, runtime, type, and consumer-build checks'
  );
} finally {
  rmSync(temporaryRoot, { recursive: true, force: true });
}

// Reuse all consumer checks for xrpl v4 and the v5 floor, not just imports.
if (xrplVersionIndex === -1) {
  for (const version of ['^4', '5.0.0']) {
    run(
      process.execPath,
      [
        fileURLToPath(import.meta.url),
        '--channel',
        releaseConfig.channel,
        '--xrpl-version',
        version,
      ],
      registryRunOptions
    );
  }
}
