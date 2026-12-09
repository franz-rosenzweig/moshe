#!/usr/bin/env python3
"""The test build's page, over DevTools (check.sh forwards it): the bridge's
conformance checks, and what the shell adds — the user agent, mosheShell before
the page's scripts, /_library/ serving pictures and refusing paths out, the
http op carrying a picture's bytes (to an echo on the Mac), the Back chain, and
info. With `voice`: writing by voice and reading aloud instead."""
import asyncio
import json
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import urllib.request

import websockets

failures = 0


def echo():
    """An echo on this Mac for the http op: it answers with the body it was sent, /slow?s=N after N seconds."""
    class Echo(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def answer(self):
            n = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(n) if n else b""
            if self.path.startswith("/slow"):
                time.sleep(float(self.path.split("=")[1]))
            try:
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except OSError:
                pass                     # /slow's asker gave up long ago

        do_PUT = do_POST = do_GET = answer

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Echo)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_address[1]


def check(ok, what, detail=""):
    global failures
    print(("PASS  " if ok else "FAIL  ") + what + (f"  [{detail}]" if detail else ""))
    if not ok:
        failures += 1


async def main(devtools, kind):
    pages = [t for t in json.load(urllib.request.urlopen(f"{devtools}/json", timeout=10)) if t.get("type") == "page"]
    page = next((t for t in pages if "appassets.androidplatform.net" in t.get("url", "")), None)
    if not page:
        print("FAIL  no page of the app's own", [t.get("url") for t in pages])
        return 1
    async with websockets.connect(page["webSocketDebuggerUrl"], max_size=80 * 1024 * 1024) as ws:
        n = 0

        async def js(expr, timeout=60):
            nonlocal n
            n += 1
            await ws.send(json.dumps({"id": n, "method": "Runtime.evaluate",
                                      "params": {"expression": expr, "awaitPromise": True, "returnByValue": True}}))
            while True:
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout))
                if msg.get("id") == n:
                    r = msg.get("result", {})
                    if "exceptionDetails" in r:
                        raise RuntimeError(r["exceptionDetails"].get("exception", {}).get("description", "error"))
                    return r.get("result", {}).get("value")

        for _ in range(80):
            if await js("!!(window.__mosheLocal && document.querySelector('.window'))"):
                break
            await asyncio.sleep(0.25)
        check(await js("!!window.__mosheLocal"), "the page opens the library")
        check(await js("window.__mosheLocal.mode") == "folder", "the page runs on the folder")
        ua = await js("navigator.userAgent")
        check("(Android shell)" in ua and "Moshe/" in ua, "the user agent names the shell", ua)
        check(await js("['savePdf','saveFile','share','openExternal'].every((k) => typeof window.mosheShell[k] === 'function')"),
              "window.mosheShell is there for the page")
        info = await js("window.__mosheStore && window.MosheStorage ? new Promise((res) => { const id = 99999; const prev = window.__mosheStorageReply; "
                        "window.__mosheStorageReply = (i, j) => { if (i === id) { window.__mosheStorageReply = prev; res(JSON.parse(j).ok); } else prev(i, j); }; "
                        "window.MosheStorage.request(id, JSON.stringify({ v: 1, op: 'info', args: {} })); }) : null")
        check(info and info.get("pollSeconds") == 15 and info.get("http") is True, "info: poll every 15 s, and op http", json.dumps(info, ensure_ascii=False))
        if kind == "voice":
            await voice(js)
            print("SELFTEST passed" if failures == 0 else f"SELFTEST {failures} failed")
            return 1 if failures else 0

        r = await js("window.__mosheLocal.conformance()", timeout=300)
        for x in (r or {}).get("results", []):
            check(x.get("ok"), f"conformance: {x.get('name')}", x.get("error") or f"{x.get('ms')} ms")

        png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg=="
        pics = await js("""(async () => {
            const st = window.__mosheStore._storage || null;
            const call = (op, args) => new Promise((res) => { const id = Math.floor(Math.random() * 1e9); const prev = window.__mosheStorageReply;
              window.__mosheStorageReply = (i, j) => { if (i === id) { window.__mosheStorageReply = prev; res(JSON.parse(j)); } else prev(i, j); };
              window.MosheStorage.request(id, JSON.stringify({ v: 1, op, args })); });
            const out = {};
            out.write = await call('writeBytes', { path: 'Notes/_media/dot.png', base64: '%s' });
            out.hebrew = await call('writeBytes', { path: 'Notes/_media/תמונה.png', base64: '%s' });
            const a = await fetch('/_library/Notes/_media/dot.png');
            out.status = a.status; out.type = a.headers.get('content-type'); out.size = (await a.arrayBuffer()).byteLength;
            out.hebrewStatus = (await fetch('/_library/Notes/_media/' + encodeURIComponent('תמונה.png'))).status;
            out.outside = (await fetch('/_library/Notes/..%%2F..%%2F..%%2Fshared_prefs%%2Fmoshe.place.xml')).status;
            out.missing = (await fetch('/_library/Notes/_media/none.png')).status;
            return out; })()""" % (png, png))
        check(pics["status"] == 200 and pics["type"] == "image/png" and pics["size"] == 79, "writeBytes, then /_library/ serves the picture", json.dumps(pics, ensure_ascii=False))
        check(pics["hebrewStatus"] == 200, "a picture with a Hebrew name is served too")
        check(pics["outside"] == 403, "a path out of the library is refused", str(pics["outside"]))
        check(pics["missing"] == 404, "a missing picture is a 404")

        # The http op carrying a picture (docs/BRIDGE.md), through the page's own httpFetch as its
        # sync sends one: bytes both ways as base64, text as text, and the page's timeout. The echo
        # runs here on the Mac, and adb reverse brings it to the phone's own 127.0.0.1.
        port = echo()
        subprocess.run(["adb", "reverse", f"tcp:{port}", f"tcp:{port}"], check=True, capture_output=True)
        try:
            http = await js("""(async () => {
                const st = window.__mosheStore.storage, out = {};
                if (!st.httpFetch) return { none: true };
                const f = st.httpFetch(), at = 'http://127.0.0.1:%d';
                const pic = new Uint8Array(3000000);
                for (let i = 0; i < pic.length; i++) pic[i] = (i * 7 + (i >> 8)) & 255;
                try {
                    const r = await f(at + '/Notes/_media/p.jpg', { method: 'PUT', body: pic, binary: true, timeout: 300 });
                    const got = new Uint8Array(await r.arrayBuffer());
                    out.status = r.status; out.same = got.length === pic.length && got.every((b, i) => b === pic[i]);
                } catch (e) { out.picture = (e.code || '') + ' ' + e.message; }
                try { out.text = await (await f(at + '/Notes/a.md', { method: 'PUT', body: '# שלום\\n' })).text(); }
                catch (e) { out.text = (e.code || '') + ' ' + e.message; }
                const t0 = Date.now();
                try { await f(at + '/slow?s=5', { method: 'PUT', body: 'x', timeout: 1 }); out.slow = 'answered'; }
                catch (e) { out.slow = e.code || e.message; }
                out.slowMs = Date.now() - t0;
                return out; })()""" % port, timeout=120)
        finally:
            subprocess.run(["adb", "reverse", "--remove", f"tcp:{port}"], capture_output=True)
        check(http.get("status") == 200 and http.get("same") is True, "http: a 3 MB picture goes as its bytes and comes back whole", json.dumps(http, ensure_ascii=False))
        check(http.get("text") == "# שלום\n", "http: text still goes and comes back as text")
        check(http.get("slow") == "EIO" and http.get("slowMs", 1e9) < 3000, "http: the page's timeout is the request's", f"{http.get('slow')} after {http.get('slowMs')} ms")

        # Back: the page goes back a pane at a time (on a phone's layout)
        if await js("matchMedia('(max-width: 760px)').matches"):
            first = await js("window.mosheBack()")
            check(first is True, "Back goes back a pane in the page first")
        print("SELFTEST passed" if failures == 0 else f"SELFTEST {failures} failed")
        return 1 if failures else 0


async def new_sheet(js):
    """A new sheet, open in the editor. On a phone a new sheet waits in the list, so it's tapped open."""
    await js("(mosheCommand('newSheet'), 1)")
    await asyncio.sleep(0.5)
    if await js("__mosheVoice.text() === null && !!document.querySelector('.card.sel')"):
        await js("(document.querySelector('.card.sel').click(), 1)")
        await asyncio.sleep(0.8)


async def voice(js):
    """Writing by voice (docs/VOICE.md): the phone's recognizer hears the sentences check.sh made with `say`, from
    a file instead of the microphone; the pauses cut them into utterances; the page carries each out in a new
    sheet. Then the phone reads a paragraph aloud, lighting each word."""
    shell = await js("JSON.stringify(Object.keys((window.mosheShell && window.mosheShell.voice) || {}))")
    print("INFO  mosheShell.voice: " + shell)
    check("speak" in shell and "stopSpeaking" in shell, "voice: the shell reads aloud (speak)")
    if "start" not in shell:
        print("INFO  voice: this phone has no recognizer for apps (or Android before 13); the page would use Whisper")
    elif not await js("window.MosheVoiceNative.hearsFile()"):
        # never the real microphone: on a phone someone may be talking
        check(False, "voice: the test build hears the file check.sh gave it, not the microphone")
    else:
        await new_sheet(js)
        before = await js("__mosheVoice.state().count")
        # voice on and listening, as its key does
        await js("(mosheMenuState().voice ? mosheCommand('listen') : mosheCommand('voice'), 1)")
        heard_all = False
        for _ in range(240):
            if await js("__mosheVoice.state().count") >= before + 9:
                heard_all = True
                break
            await asyncio.sleep(0.5)
        state = await js("__mosheVoice.state()")
        await js("(mosheCommand('listen'), 1)")                                   # stop
        heard = list(reversed(state["heard"][: state["count"] - before]))
        for h in heard:
            print("INFO  voice heard " + json.dumps([h["said"], h["kind"], h["msg"], h["how"]], ensure_ascii=False))
        if state.get("caption"):
            print("INFO  voice caption: " + state["caption"])
        check(heard_all, "voice: nine utterances heard, one at each pause", f"{len(heard)} heard, mic {state['mic']}")
        kinds = " ".join(h["kind"] for h in heard[:9])
        check(kinds == "text command text command command command command ignored command", "voice: text, commands and sleep told apart", kinds)
        text = await js("__mosheVoice.text()")
        # Google's recognizers write "the West", Apple's "the west": either is what was said
        check(text in ("The storm came in from the west.\n\nIt rained for three days.", "The storm came in from the West.\n\nIt rained for three days."),
              "voice: the sheet says what was said", json.dumps(text))
        check(any("Android" in h["how"] for h in heard), "voice: heard by Android's recognizer")

    # the page's own microphone (Whisper, where the phone has no recognizer): granted to the app's page
    mic = await js("navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => (s.getTracks().forEach((t) => t.stop()), 'granted'), (e) => e.name)")
    check(mic in ("granted", "NotFoundError", "NotReadableError"), "voice: the page may use the microphone (for Whisper)", mic)
    print("INFO  the WebView's own speechSynthesis: " + await js("'speechSynthesis' in window ? (speechSynthesis.getVoices().length + ' voices') : 'none'"))

    # reading aloud: what's said is handed over as if heard; the app reads it and says where each word is
    await js("(window.__spoken = [], ((f) => { window.mosheVoice.spoken = (a, b) => { window.__spoken.push([a, b]); f(a, b); }; })(window.mosheVoice.spoken), 1)")
    if not await js("__mosheVoice.text()"):
        await new_sheet(js)
        await js("(mosheVoice.final('The storm came in from the west.', { how: 'check.py' }), 1)")
        await asyncio.sleep(0.8)
    await js("(mosheVoice.final('read this paragraph', { how: 'check.py' }), 1)")
    started = False
    for _ in range(40):
        if await js("__mosheVoice.state().reading"):
            started = True
            break
        await asyncio.sleep(0.25)
    lit = False
    for _ in range(80):
        if await js("!!document.querySelector('.cm-voice-word')"):
            lit = True
        if not await js("__mosheVoice.state().reading"):
            break
        await asyncio.sleep(0.25)
    spoken = await js("window.__spoken")
    last = await js("JSON.stringify(__mosheVoice.state().heard[0])")
    check(started, "reading aloud: it starts", last)
    check(len(spoken or []) >= 3, "reading aloud: the app says where each word is", json.dumps(spoken))
    check(not await js("__mosheVoice.state().reading"), "reading aloud: it ends")
    print("INFO  reading aloud: a word was lit in the text" if lit else "INFO  reading aloud: no word was lit")


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "app")))
