FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production

COPY package.json ./
RUN yarn install --production --non-interactive --ignore-scripts

COPY --chown=node:node . .
USER node
EXPOSE 3000
CMD ["node", "app.js"]
