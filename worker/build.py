"""Arma public/index.html a partir de la app (app/app.html) + el puente (shim/shim.js)."""
import json, pathlib
root = pathlib.Path(__file__).parent
app = (root / 'app' / 'app.html').read_text(encoding='utf-8')
shim = (root / 'shim' / 'shim.js').read_text(encoding='utf-8')
cfg = json.loads((root / 'app' / 'marca.json').read_text(encoding='utf-8'))
head = f'''<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="{cfg['color']}">
<meta name="description" content="{cfg['descripcion']}">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/icons/icon-192.png">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<style>:root{{color-scheme:light;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}}body{{margin:0}}img{{max-width:100%}}[hidden]{{display:none!important}}</style>
<script>{shim}</script>
</head><body>
'''
(root / 'public' / 'index.html').write_text(head + app + '\n</body></html>\n', encoding='utf-8')
manifest = {"name": cfg['nombre'], "short_name": cfg['corto'], "description": cfg['descripcion'], "start_url": "/", "scope": "/",
  "display": "standalone", "background_color": cfg['fondo'], "theme_color": cfg['color'], "lang": "es",
  "icons": [{"src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png"},
            {"src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png"},
            {"src": "/icons/maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"}]}
(root / 'public' / 'manifest.webmanifest').write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding='utf-8')
print('public/index.html listo')
