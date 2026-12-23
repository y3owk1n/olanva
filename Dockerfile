FROM node:26.15.1-trixie-slim AS build
RUN npm install -g pnpm@12.30.1
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile --filter "@olanva/ingest..." --filter "@olanva/api..." --filter "@olanva/worker..." --filter "@olanva/cli..."
RUN pnpm exec turbo run build --filter "@olanva/ingest" --filter "@olanva/api" --filter "@olanva/worker" --filter "@olanva/cli"
RUN for app in ingest api worker cli; do pnpm --filter "@olanva/$app" deploy --prod "/out/$app"; done

FROM node:26.15.1-trixie-slim
WORKDIR /app
COPY --from=build /out /app
COPY deploy/run.sh /app/run.sh
# Where each process installs the pinned plugins at start (D30), and where Compose keeps the keys (B385).
RUN mkdir /app/plugins /app/keys && chown node:node /app/plugins /app/keys
USER node
EXPOSE 8080
ENTRYPOINT ["/app/run.sh"]
