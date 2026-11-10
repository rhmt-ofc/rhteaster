const path = require("path");

module.exports = {
  apps: [
    {
      name: "tg-bot",
      script: path.join(__dirname, "telegram-bot", "index.js"),
      cwd: __dirname,
      autorestart: true,
      watch: false,
      max_memory_restart: "450M",
      env: {
        NODE_ENV: "production",
        HOME: process.env.HOME || "/home/rdev"
      }
    },
    {
      name: "wa-bot",
      script: path.join(__dirname, "whatsapp-bot", "index.js"),
      cwd: path.join(__dirname, "whatsapp-bot"),
      autorestart: true,
      watch: false,
      max_memory_restart: "500M",
      env: {
        NODE_ENV: "production",
        HOME: process.env.HOME || "/home/rdev"
      }
    }
  ]
};
