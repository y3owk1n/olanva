FROM node:26.15.1-trixie-slim AS build
RUN npm install -g pnpm@12.30.1
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile --filter "@fluxwren/ingest..." --filter "@fluxwren/api..." --filter "@fluxwren/worker..." --filter "@fluxwren/cli..."
RUN pnpm exec turbo run build --filter "@fluxwren/ingest" --filter "@fluxwren/api" --filter "@fluxwren/worker" --filter "@fluxwren/cli"
RUN for app in ingest api worker cli; do pnpm --filter "@fluxwren/$app" deploy --prod "/out/$app"; done

FROM node:26.15.1-trixie-slim
WORKDIR /app
COPY --from=build /out /app
COPY deploy/run.sh /app/run.sh
# Where each process installs the pinned plugins at start (D30).
RUN mkdir /app/plugins && chown node:node /app/plugins
USER node
EXPOSE 8080
ENTRYPOINT ["/app/run.sh"]
