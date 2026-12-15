const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);

// Watch only shared monorepo packages & pure shared utils/services (avoids crawling root .git & large archives)
config.watchFolders = [
  path.resolve(workspaceRoot, 'packages'),
  path.resolve(workspaceRoot, 'src'),
  path.resolve(workspaceRoot, 'node_modules/qrcode'),
  path.resolve(workspaceRoot, 'node_modules/dijkstrajs'),
  path.resolve(workspaceRoot, 'node_modules/xlsx'),
];

config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];

const ALIAS_ENTRIES = {
  '@shared-types': path.resolve(workspaceRoot, 'packages/shared-types/index.ts'),
  '@permissions': path.resolve(workspaceRoot, 'packages/permissions/index.ts'),
  '@business-rules': path.resolve(workspaceRoot, 'packages/business-rules/index.ts'),
  '@validation': path.resolve(workspaceRoot, 'packages/validation/index.ts'),
  '@api-client': path.resolve(workspaceRoot, 'packages/api-client/index.ts'),
  'qrcode/lib/core/qrcode': path.resolve(workspaceRoot, 'node_modules/qrcode/lib/core/qrcode.js'),
  dijkstrajs: path.resolve(workspaceRoot, 'node_modules/dijkstrajs/dijkstra.js'),
  xlsx: path.resolve(workspaceRoot, 'node_modules/xlsx/dist/xlsx.mini.min.js'),
};

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (ALIAS_ENTRIES[moduleName]) {
    return {
      filePath: ALIAS_ENTRIES[moduleName],
      type: 'sourceFile',
    };
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
