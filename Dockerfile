FROM node:22-alpine
WORKDIR /app
COPY package.json server.js db.js help.json ./
COPY public ./public
ENV DB_PATH=/data/data.db
RUN mkdir /data && chown node /data
USER node
VOLUME /data
EXPOSE 3000
CMD ["node","server.js"]
