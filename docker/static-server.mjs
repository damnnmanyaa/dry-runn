import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";

const root = resolve(process.argv[2] ?? "/workspace");
const port = Number(process.argv[3] ?? 3000);
const types = {
	".html": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".ico": "image/x-icon",
};

createServer(async (req, res) => {
	const url = new URL(req.url ?? "/", "http://localhost");
	const path = normalize(join(root, decodeURIComponent(url.pathname)));
	if (!path.startsWith(root)) {
		res.writeHead(403);
		return res.end("forbidden");
	}
	const target = (await stat(path).catch(() => null))?.isDirectory()
		? join(path, "index.html")
		: path;
	const info = await stat(target).catch(() => null);
	if (!info?.isFile()) {
		res.writeHead(404, { "content-type": "text/plain" });
		return res.end("not found");
	}
	res.writeHead(200, {
		"content-type": types[extname(target)] ?? "application/octet-stream",
	});
	createReadStream(target).pipe(res);
}).listen(port, "0.0.0.0", () => {
	console.log(`static server listening on port ${port}`);
});
