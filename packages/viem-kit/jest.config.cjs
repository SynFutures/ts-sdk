/** @type {import('jest').Config} */
module.exports = {
    testEnvironment: 'node',
    rootDir: '.',
    testMatch: ['<rootDir>/tests/{unit,anvil}/**/*.test.ts'],
    restoreMocks: true,
    collectCoverageFrom: ['<rootDir>/src/**/*.ts'],
    moduleFileExtensions: ['ts', 'js'],
    moduleNameMapper: {
        '^@derivation-tech/viem-ledger$': '<rootDir>/../viem-ledger/dist',
    },
    transform: {
        '^.+\\.ts$': ['@swc/jest', { jsc: { target: 'es2022', parser: { syntax: 'typescript' } } }],
    },
};
