#!/usr/bin/env node
// queue-server.mjs <port>: a queue broker that makes each queue in two calls.
//   PUT    /queues/<name>  202 {ready:false} while it makes the queue, 200 {ready:true} after
//   DELETE /queues/<name>  204, whether the queue existed or not
import { createServer } from "node:http";

const port = Number(process.argv[2]);
const queues = new Map();

createServer((request, response) => {
  const name = new URL(request.url, "http://localhost").pathname.replace(/^\/queues\//, "");
  response.setHeader("content-type", "application/json");
  if (request.method === "DELETE") {
    queues.delete(name);
    response.statusCode = 204;
    response.end();
  } else if (request.method === "PUT" && !queues.get(name)) {
    queues.set(name, true);
    response.statusCode = 202;
    response.end(JSON.stringify({ ready: false }));
  } else {
    response.end(JSON.stringify({ ready: true }));
  }
}).listen(port);
