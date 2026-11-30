/* eslint-env node */
module.exports = {
  root: true,
  ignorePatterns: ['functions/**', 'dist/**', 'node_modules/**'],
  env: {
    browser: true,
    es2022: true,
    node: true
  },
  extends: ['eslint:recommended'],
  overrides: [
    {
      files: ['cypress/e2e/**/*.{cy,spec}.js', 'cypress/support/**/*.js'],
      extends: ['plugin:cypress/recommended']
    }
  ],
  parserOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module'
  },
  rules: {
    'no-unused-vars': ['error', { argsIgnorePattern: '^_' }]
  }
}
