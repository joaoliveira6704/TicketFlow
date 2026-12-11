// Builds the OpenAPI spec served at /api/events/docs.
// The whole spec lives in services/events/swagger.yaml. swagger-jsdoc uses it as the base
// definition and would also merge any `@openapi` comment blocks found in src/routes/.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import swaggerJsdoc from 'swagger-jsdoc';
import YAML from 'yaml';

const here = path.dirname(fileURLToPath(import.meta.url));
// Absolute paths, so it works whatever folder node was started from
const SPEC_FILE = path.join(here, '..', '..', 'swagger.yaml');
const ROUTES_GLOB = path.join(here, '..', 'routes', '*.js').replaceAll('\\', '/');

export const openapiSpec = swaggerJsdoc({
  definition: YAML.parse(readFileSync(SPEC_FILE, 'utf8')),
  apis: [ROUTES_GLOB],
});
