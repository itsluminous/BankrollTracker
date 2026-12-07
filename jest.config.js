module.exports = {
  testEnvironment: 'jest-environment-jsdom',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  // On GitHub Actions failing tests and test files that failed to run are also written as
  // check-run annotations, up to GitHub's 10 per step (see scripts/jest-github-annotations.js).
  // Local runs are unchanged.
  reporters: process.env.GITHUB_ACTIONS === 'true' ? ['default', '<rootDir>/scripts/jest-github-annotations.js'] : ['default'],
  moduleNameMapper: {
    '^@/components/(.*)$': '<rootDir>/src/components/$1',
    '^@/app/(.*)$': '<rootDir>/src/app/$1',
    '^@/lib/(.*)$': '<rootDir>/src/lib/$1',
    '^@/hooks/(.*)$': '<rootDir>/src/hooks/$1'
  },
  transformIgnorePatterns: [
    '/node_modules/(?!lucide-react)/'
  ],
  transform: {
    '^.+\\.(js|jsx|ts|tsx)$': ['babel-jest', { presets: ['next/babel'] }],
  },
};