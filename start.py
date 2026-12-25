"""Starts the prototype at http://localhost:8000. Needs only Python 3."""
import functools, http.server, os, sys, threading, webbrowser
port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
H = http.server.SimpleHTTPRequestHandler
H.extensions_map.update({'.wasm': 'application/wasm', '.js': 'text/javascript', '.json': 'application/json'})
class Handler(H):
    def log_message(self, *a): pass
folder = os.path.dirname(os.path.abspath(__file__))
srv = http.server.ThreadingHTTPServer(('127.0.0.1', port), functools.partial(Handler, directory=folder))
print(f'Voice prototype: http://localhost:{port}  (Ctrl+C to stop)')
if '--no-open' not in sys.argv: threading.Timer(0.5, webbrowser.open, [f'http://localhost:{port}']).start()
try: srv.serve_forever()
except KeyboardInterrupt: pass
