// Tests compile the engine from source (no build step needed); the published
// package resolves @srckube/automation-engine through its built main.
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['<rootDir>/test/**/*.test.ts'],
  testPathIgnorePatterns: ['/node_modules/', '/dist/'],
  moduleNameMapper: { '^@srckube/automation-engine$': '<rootDir>/../engine/src/index.ts' }
};
