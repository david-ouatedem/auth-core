// Packages are "type": "module", so dist/cjs needs its own package.json for Node to load it as CommonJS.
import { writeFileSync } from 'node:fs'

writeFileSync('dist/cjs/package.json', '{ "type": "commonjs" }\n')
