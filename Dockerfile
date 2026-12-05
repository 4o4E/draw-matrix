FROM node:22-alpine
WORKDIR /app
COPY source/server/ source/server/
COPY source/web/dist/ source/web/dist/
ENV NODE_ENV=production
USER node
EXPOSE 4198
CMD ["node", "--use-system-ca", "source/server/start.mjs", "--container"]
