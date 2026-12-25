FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY server.js isds-payroll.mjs isds-mobile-test.mjs isds-inbox.mjs isds-outbox.mjs isds-regzec.mjs ./
COPY finance-intake-worker.mjs finance-intake-core.mjs finance-intake-ocr.mjs finance-invoice-stamp.mjs bapa-order-parser.mjs ./
ENV PORT=10000
EXPOSE 10000
CMD ["npm", "start"]
