// The commit this site was built from. `scripts/skipDeploy.sh` reads it off the
// live site to tell whether a new deploy would change anything. Only Netlify
// sets `COMMIT_REF`, so any other build leaves the file empty.

import type { APIRoute } from "astro"

export const GET: APIRoute = () => new Response(process.env.COMMIT_REF ?? "")
