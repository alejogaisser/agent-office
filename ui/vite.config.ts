import { defineConfig } from "vite";

export default defineConfig({
  plugins: [{
    name: "island-preview",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((request, _response, next) => {
        const incoming: typeof request & { url?: string } = request;
        const url = new URL(incoming.url ?? "/", "http://localhost");
        if (url.pathname === "/" && (["test", "role"].includes(url.searchParams.get("island") ?? "") || ["lod", "equipos", "viaje"].includes(url.searchParams.get("fixture") ?? "")
          || url.searchParams.get("kit") === "1")) {
          incoming.url = `/island-preview.html${url.search}`;
        }
        next();
      });
    },
  }],
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  build: { target: "es2022", outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 900 },
});
