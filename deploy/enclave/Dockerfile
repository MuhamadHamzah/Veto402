# The guard as a program for an Intel TDX enclave. build.sh in this folder builds it.
ARG NODE=node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202

FROM ${NODE} AS build
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /veto402
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter veto402-mcp... \
  && pnpm --filter veto402-mcp... build \
  && node packages/sdk/scripts/model-files.mjs copy \
  && pnpm --filter veto402-mcp deploy --prod --legacy /guard
# What the guard does not need, so that it may change without making another guard. The file
# .modules.yaml is even different after every build.
RUN cd /guard && rm README.md node_modules/@veto402/sdk/README.md node_modules/.modules.yaml \
  && cd node_modules/.pnpm/onnxruntime-node@*/node_modules/onnxruntime-node/bin/napi-v* \
  && rm -r darwin win32 linux/arm64

FROM ${NODE}
LABEL org.opencontainers.image.source=https://github.com/MuhamadHamzah/Veto402
ENV NODE_ENV=production
WORKDIR /guard
COPY --from=build /guard .
EXPOSE 4402
CMD ["node", "dist/index.js", "guard", "--enclave", "--host", "0.0.0.0"]
