FROM node:20-alpine AS development

# Prisma's query engine needs OpenSSL.
RUN apk add --no-cache openssl

WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma/

RUN npm ci

COPY . .

RUN npx prisma generate

CMD ["npm", "run", "start:dev"]

FROM development AS builder

RUN npm run build

FROM node:20-alpine3.22

# pg_dump, pg_restore and psql are required by the backup and verification jobs.
RUN apk add --no-cache postgresql16-client

RUN apk add --no-cache openssl

WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma/

RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma

EXPOSE 3000

CMD ["node", "dist/main"]
