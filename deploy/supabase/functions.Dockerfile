# Edge Functions image: the runtime plus our function code, baked in at build time.
# (Mounting the code from the repo checkout breaks after a redeploy, because Dokploy
# re-clones the repo and a running container keeps pointing at the deleted copy.)
ARG EDGE_RUNTIME_IMAGE=supabase/edge-runtime:v1.77.9
FROM ${EDGE_RUNTIME_IMAGE}
COPY --from=router main /home/deno/functions/main
COPY --from=router deno.jsonc /home/deno/functions/deno.jsonc
COPY admin-users /home/deno/functions/admin-users
COPY push /home/deno/functions/push
