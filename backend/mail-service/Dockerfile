FROM node:22-alpine
WORKDIR /app
RUN apk add --no-cache libxml2-utils
COPY package.json ./
RUN npm install --omit=dev
COPY server.js isds-payroll.mjs isds-mobile-test.mjs isds-inbox.mjs isds-outbox.mjs isds-regzec.mjs ./
COPY isds-regzec-automation.mjs isds-regzec-automation-store.mjs isds-regzec-protocol.mjs regzec-xml.mjs ./
COPY regzec-schemas ./regzec-schemas
COPY finance-intake-worker.mjs finance-intake-core.mjs finance-intake-ocr.mjs finance-invoice-stamp.mjs bapa-order-parser.mjs ./
ENV PORT=10000
EXPOSE 10000
CMD ["npm", "start"]
