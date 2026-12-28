FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY src/ ./src/
COPY zones/ ./zones/
COPY deploy/dns.config.docker.json ./dns.config.json
USER node
EXPOSE 1053/udp 1053/tcp 9100/tcp
CMD ["node", "src/index.ts", "dns.config.json"]
