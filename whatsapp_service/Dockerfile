FROM node:20-alpine

WORKDIR /app

# Native build deps required by Baileys
RUN apk add --no-cache python3 make g++

COPY package.json ./
RUN npm install --production

COPY index.js ./

# Session directory (mounted as Docker volume for persistence)
RUN mkdir -p wa_session

CMD ["node", "index.js"]
