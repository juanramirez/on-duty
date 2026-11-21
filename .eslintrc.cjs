module.exports = {
  root: true,
  ignorePatterns: ["web/vendor/", "node_modules/"],
  env: {
    browser: true,
    es2022: true,
    node: true
  },
  extends: [
    'eslint:recommended'
  ],
  globals: {
    Atomics: 'readonly',
    SharedArrayBuffer: 'readonly'
  },
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'module'
  },
  rules: {
    // `const {pricingTier, beta, version, ...rest} = x` is how a few fields are left out of a copy
    'no-unused-vars': ['error', {ignoreRestSiblings: true}]
  },
  overrides: [
    {
      files: ['test/**/*.js'],
      env: {
        jest: true
      }
    }
  ]
}
