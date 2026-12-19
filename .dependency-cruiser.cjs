/** @type {import('dependency-cruiser').IConfiguration} */
const workspaceRoot = '^(?:packages|test)/'
const ownPackage = '^((?:packages|test)/(?:(?:frameworks|ignorers|toolchain)/)?[^/]+)/'
const productionSource = '^packages/(?:[^/]+|(?:frameworks|ignorers|toolchain)/[^/]+)/src/'
const notProductionTest = '(?:^|/)(?:__tests__|tests?|__fixtures__)/|\\.(?:test|spec)\\.[cm]?[jt]sx?$'
const strykerImplementationNames =
  'stryker-js|stryker-js-instrumenter|stryker-js-vitest-runner|stryker-js-typescript-checker|stryker-js-html-reporter|stryker-js-plugin-runtime|stryker-package'
const strykerImplementationPackage =
  `(?:^packages/(?:${strykerImplementationNames})/|(?:^|/)node_modules/@systemfsoftware/(?:${strykerImplementationNames})/)`
const parserPackage = '(^|/)node_modules/(?:oxc-parser|oxc-walker)/'

module.exports = {
  forbidden: [
    {
      name: 'no-unresolvable-import',
      comment: 'An import the cruiser cannot resolve escapes every other rule.',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'no-runtime-cycle',
      comment: 'A cycle of runtime imports. Type-only cycles are erased and allowed.',
      severity: 'error',
      from: {},
      to: {
        circular: true,
        dependencyTypesNot: ['type-only', 'pre-compilation-only'],
        viaOnly: { dependencyTypesNot: ['type-only', 'pre-compilation-only'] },
      },
    },
    {
      name: 'no-dev-dependency-in-production-code',
      comment:
        'Production source imports only dependencies, never devDependencies. Packages that inline their runtime closure from devDependencies (stryker-js, stryker-js-vitest-runner, stryker-js-typescript-checker) are exempt.',
      severity: 'error',
      from: {
        path: productionSource,
        pathNot: [
          notProductionTest,
          '^packages/(?:stryker-js|stryker-js-vitest-runner|stryker-js-typescript-checker)/',
        ],
      },
      to: {
        dependencyTypes: ['npm-dev'],
        dependencyTypesNot: ['npm-peer', 'type-only', 'pre-compilation-only'],
        pathNot: [
          'node_modules/vitest/',
          'node_modules/@systemfsoftware/vitest/',
          '/\\.pnpm/vitest@',
          '/\\.pnpm/@systemfsoftware\\+vitest@',
        ],
      },
    },
    {
      name: 'package-reaches-no-other-package-internals',
      comment: 'A package imports another package by its name and exports, never by a path into its folder.',
      severity: 'error',
      from: { path: ownPackage },
      to: { path: workspaceRoot, pathNot: '^$1/', dependencyTypes: ['local'] },
    },
    {
      name: 'e2e-reaches-no-stryker-implementation',
      comment:
        'The e2e lane decodes the packed CLI through contracts and never imports a Stryker implementation package.',
      severity: 'error',
      from: { path: '^(?:test/e2e/tests|test/e2e-core/src)/' },
      to: { path: strykerImplementationPackage },
    },
    {
      name: 'ignorer-kit-root-reaches-no-parser',
      comment: 'The parser-free root entry of @systemfsoftware/stryker-ignorer-kit never reaches parser packages.',
      severity: 'error',
      from: { path: '^packages/ignorers/kit/src/', pathNot: '^packages/ignorers/kit/src/tester/' },
      to: { path: parserPackage, reachable: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: {
      path:
        '^(?:(?:packages|test)/(?:[^/]+|(?:frameworks|ignorers|toolchain)/[^/]+)/(?:dist|build|coverage)|test/e2e/(?:testResources|scripts))/',
    },
    tsPreCompilationDeps: 'specify',
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['@systemfsoftware/source', 'import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types'],
    },
    skipAnalysisNotInRules: true,
    cache: { folder: 'node_modules/.cache/dependency-cruiser', strategy: 'content' },
  },
}
