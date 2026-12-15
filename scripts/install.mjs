#!/usr/bin/env node
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(__dirname, "..")
const configDir = process.env.XDG_CONFIG_HOME
  ? path.join(process.env.XDG_CONFIG_HOME, "opencode")
  : path.join(os.homedir(), ".config", "opencode")
const configPath = path.join(configDir, "opencode.json")

fs.mkdirSync(configDir, { recursive: true })
const config = fs.existsSync(configPath)
  ? JSON.parse(fs.readFileSync(configPath, "utf8"))
  : { $schema: "https://opencode.ai/config.json" }

if (!Array.isArray(config.plugins)) config.plugins = []

const normalizedTarget = path.resolve(pluginRoot).toLowerCase()
const alreadyInstalled = config.plugins.some((entry) => {
  const pkg = typeof entry === "string" ? entry : entry?.package
  return typeof pkg === "string" && path.resolve(pkg).toLowerCase() === normalizedTarget
})

if (!alreadyInstalled) {
  config.plugins.push(pluginRoot)
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", "utf8")
  console.log(`Installed plugin "${pluginRoot}" into ${configPath}`)
} else {
  console.log(`Plugin "${pluginRoot}" is already registered in ${configPath}`)
}
console.log("OpenCode watches opencode.json and reloads plugins + skills automatically (or run /reload).")
