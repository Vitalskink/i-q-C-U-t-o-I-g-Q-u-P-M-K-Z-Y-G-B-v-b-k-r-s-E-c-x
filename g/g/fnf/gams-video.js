/* gams-video.js - play cutscene videos that live inside a mod.
 *
 * The engine hands every video to an HTML <video> element as a plain path
 * like "assets/videos/videos/TricksterMan.mp4". That works for the game's own
 * videos, which exist as real files, but a mod's videos only exist inside the
 * mods.zip that the game loads into memory, so the element gets a 404 and the
 * cutscene stays black.
 *
 * This patch answers those paths from the loaded mod filesystem and feeds the
 * element a blob URL instead. Paths that are already real URLs (blob:, data:,
 * http:) and videos that no mod provides are left alone, so the game's own
 * videos keep loading exactly as before.
 *
 * Funkin.js keeps its Haxe classes inside a closure; globalThis.__hx is the
 * class map the engine itself uses for late patches, so look them up there.
 * The engine registers its classes while the page loads, which can finish
 * after this file runs, so keep trying until openfl.net.NetStream exists.
 */
(function () {
  'use strict';
  if (window.__gamsVideoFix) return;
  window.__gamsVideoFix = true;

  function hx(name) {
    var classes = (typeof globalThis !== 'undefined' && globalThis.__hx) || window.__hx;
    return classes ? classes[name] : null;
  }

  var MIME = {
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    webm: 'video/webm',
    ogv: 'video/ogg',
    ogg: 'video/ogg',
    mov: 'video/quicktime'
  };

  function isDirectUrl(path) {
    return /^(?:blob:|data:|https?:|\/\/)/i.test(path);
  }

  function stripQuery(path) {
    return String(path).split('#')[0].split('?')[0];
  }

  /* "assets/videos/videos/x.mp4" -> also try "videos/videos/x.mp4", and a
     mod that keeps its own assets/ folder still matches the full path. */
  function relativePaths(path) {
    var clean = stripQuery(path).replace(/\\/g, '/').replace(/^\/+/, '');
    var list = [clean];
    if (clean.indexOf('assets/') === 0) list.push(clean.slice(7));
    else list.push('assets/' + clean);
    return list;
  }

  function modVideoUrl(path) {
    if (!path || typeof path !== 'string' || isDirectUrl(path)) return null;

    var clean = stripQuery(path);
    var dot = clean.lastIndexOf('.');
    var type = dot < 0 ? '' : MIME[clean.slice(dot + 1).toLowerCase()];
    if (!type) return null;

    var loader = hx('funkin.modding.WebModLoader');
    if (!loader || typeof loader.getModFileSystem !== 'function') return null;

    var fs;
    try { fs = loader.getModFileSystem(); } catch (e) { return null; }
    if (!fs || !fs.files) return null;

    var ids = [];
    try { ids = loader.getLoadedModIds() || []; } catch (e) { ids = []; }

    var rels = relativePaths(path);
    for (var i = ids.length - 1; i >= 0; i--) {
      var id = ids[i];
      if (!id) continue;
      for (var r = 0; r < rels.length; r++) {
        var full = 'mods/' + id + '/' + rels[r];
        var bytes = null;
        try {
          if (fs.exists(full)) bytes = fs.getFileBytes(full);
        } catch (e) { bytes = null; }
        if (!bytes || !bytes.b || !bytes.b.bufferValue || !bytes.b.bufferValue.byteLength) continue;
        try {
          return URL.createObjectURL(new Blob([bytes.b.bufferValue], { type: type }));
        } catch (e) { return null; }
      }
    }
    return null;
  }

  /* VideoCutscene.play() refuses to start a video unless Assets.exists() says
     the "videos:..." id is there. Mod videos resolve fine under the bare path
     (assets/videos/videos/x.mp4) but not with the library prefix, so the check
     fails and the cutscene is skipped before NetStream is ever called. Accept
     the prefixed id when the bare path resolves. */
  function hasVideoAsset(Assets) {
    if (!Assets || Assets.exists.__gamsPatched) return;
    var exists = Assets.exists;
    var patched = function (id, type, allowCompressedTextures) {
      var result = false;
      try { result = exists.apply(this, arguments); } catch (e) { result = false; }
      if (result) return true;
      if (typeof id === 'string' && id.indexOf('videos:') === 0) {
        try {
          if (exists.call(this, id.slice(id.indexOf(':') + 1), type, allowCompressedTextures)) return true;
        } catch (e) { /* ignore */ }
      }
      return result;
    };
    patched.__gamsPatched = true;
    Assets.exists = patched;
  }

  /* FlxSound only fires onComplete from a real soundComplete event when its
     tracked _time is within 3 seconds of the end. If the frame loop stalls
     (background tab, slow device), _time can be stale when the audio finishes,
     so the completion is dropped, _time resets to 0, and the song never ends.
     The channel is already disposed by the time this event arrives, which is
     proof the audio really finished, so restore the end time before letting
     FlxSound run its normal completion/loop handling. */
  function installSoundCompleteFix() {
    var FS = hx('flixel.sound.FlxSound');
    if (!FS || !FS.prototype || typeof FS.prototype.stopped !== 'function') return false;
    if (FS.prototype.stopped.__gamsPatched) return true;
    var originalStopped = FS.prototype.stopped;
    var patchedStopped = function (event) {
      try {
        var end = (this.endTime == null || this.endTime <= 0) ? this._length : this.endTime;
        if (event != null && end > 0 && this._time < end - 3000) {
          var channel = this._channel;
          if (channel == null || channel.__isValid === false) {
            this._time = end;
          }
        }
      } catch (e) { /* ignore */ }
      return originalStopped.apply(this, arguments);
    };
    patchedStopped.__gamsPatched = true;
    FS.prototype.stopped = patchedStopped;
    return true;
  }

  /* The asset-fallback block below runs in its own closure and also needs
     this fix, so make it reachable there. */
  window.__gamsSoundCompleteFix = installSoundCompleteFix;

  function install() {
    var NetStream = hx('openfl.net.NetStream');
    if (!NetStream || !NetStream.prototype || typeof NetStream.prototype.play !== 'function') return false;
    installSoundCompleteFix();
    hasVideoAsset(hx('openfl.utils.Assets'));
    if (NetStream.prototype.play.__gamsPatched) return true;

    var play = NetStream.prototype.play;
    var patched = function (url) {
      var blobUrl = null;
      try { blobUrl = modVideoUrl(url); } catch (e) { blobUrl = null; }
      if (blobUrl) {
        try {
          if (this.__gamsVideoUrl) URL.revokeObjectURL(this.__gamsVideoUrl);
        } catch (e) { /* ignore */ }
        this.__gamsVideoUrl = blobUrl;
        return play.call(this, blobUrl);
      }
      return play.apply(this, arguments);
    };
    patched.__gamsPatched = true;
    NetStream.prototype.play = patched;

    var close = NetStream.prototype.close;
    NetStream.prototype.close = function () {
      try {
        if (this.__gamsVideoUrl) {
          URL.revokeObjectURL(this.__gamsVideoUrl);
          this.__gamsVideoUrl = null;
        }
      } catch (e) { /* ignore */ }
      return close.apply(this, arguments);
    };
    return true;
  }

  if (!install()) {
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (install() || tries > 1200) clearInterval(timer);
    }, 50);
  }
})();

/* gams-asset-fallback - make mod assets that were not in the game's preload
 * list readable synchronously.
 *
 * Polymod adds every mod file to the asset library, but the engine's preload
 * list only knows the base game's paths.  When a mod script asks for a sound or
 * image that was never preloaded, lime.utils.Assets.getAsset() hits the
 * "exists, but only asynchronously" branch and returns null (the build turns
 * that into an error).  Indie Cross does this for its mid-song attack sounds
 * and for the animated results screen.
 *
 * This shell-level shim reads those files straight out of the loaded mods.zip
 * and builds the same objects lime would have built.  Base-game assets are
 * untouched because the original lookup succeeds for them.
 */
(function () {
  'use strict';
  if (window.__gamsAssetFallback) return;
  window.__gamsAssetFallback = true;

  var installSoundCompleteFix = window.__gamsSoundCompleteFix || function () { return false; };

  function hx(name) {
    var classes = (typeof globalThis !== 'undefined' && globalThis.__hx) || window.__hx;
    return classes ? classes[name] : null;
  }

  function bytesOf(value) {
    if (!value) return null;
    try {
      if (value.b && value.b.bufferValue) return value.b.bufferValue;
      if (value.bufferValue) return value.bufferValue;
      if (value instanceof Uint8Array) return value;
    } catch (e) { /* ignore */ }
    return null;
  }

  var pathCache = Object.create(null);

  /* Map an engine asset id to the matching file inside the loaded mods.zip.
     Ids reach us in several shapes:
       assets/sounds/cup/attacks/chaser1.mp3     (most engine calls)
       shared:assets/shared/images/.../x.png     (Paths.* with a library)
       shared/images/.../x.png                   (Polymod style)
     Mods put a library's files in its own folder, so try the library name
     both with and without the "assets/<lib>/" prefix, and swap mp3<->ogg
     because mods usually ship ogg while the engine asks for mp3. */
  function modPathCandidates(id) {
    var colon = id.indexOf(':');
    var lib = colon > 0 ? id.slice(0, colon) : '';
    var naked = colon > 0 ? id.slice(colon + 1) : id;
    var list = [];
    function add(p) {
      if (p && list.indexOf(p) < 0) list.push(p);
    }
    add(naked);
    if (lib && lib !== 'default') add(lib + '/' + naked);
    if (naked.indexOf('assets/') === 0) add(naked.slice(7));
    else add('assets/' + naked);
    if (lib) add(naked.replace(/^assets\//, ''));

    var swapped = list.slice();
    for (var i = 0; i < swapped.length; i++) {
      var p = swapped[i];
      if (/\.mp3$/i.test(p)) add(p.replace(/\.mp3$/i, '.ogg'));
      else if (/\.ogg$/i.test(p)) add(p.replace(/\.ogg$/i, '.mp3'));
      else if (/\.wav$/i.test(p)) add(p.replace(/\.wav$/i, '.ogg'));
    }
    return list;
  }

  function modFileSystem() {
    var loader = hx('funkin.modding.WebModLoader');
    if (!loader || typeof loader.getModFileSystem !== 'function') return null;
    var fs;
    try { fs = loader.getModFileSystem(); } catch (e) { return null; }
    return fs && fs.files ? fs : null;
  }

  function resolveModPath(id) {
    if (typeof id !== 'string' || !id) return null;
    if (id in pathCache) return pathCache[id];
    var loader = hx('funkin.modding.WebModLoader');
    var fs = modFileSystem();
    if (!loader || !fs) return null;
    var ids = [];
    try { ids = loader.getLoadedModIds() || []; } catch (e) { ids = []; }
    var list = modPathCandidates(id);
    for (var n = ids.length - 1; n >= 0; n--) {
      var modId = ids[n];
      if (!modId) continue;
      for (var j = 0; j < list.length; j++) {
        var full = 'mods/' + modId + '/' + list[j];
        var ok = false;
        try { ok = fs.exists(full); } catch (e) { ok = false; }
        if (ok) {
          pathCache[id] = full;
          return full;
        }
      }
    }
    return null;
  }

  function modFileExists(id) {
    return resolveModPath(id) != null;
  }

  function modBytes(id) {
    var full = resolveModPath(id);
    if (!full) return null;
    var fs = modFileSystem();
    if (!fs) return null;
    var bytes = null;
    try { bytes = fs.getFileBytes(full); } catch (e) { bytes = null; }
    return bytesOf(bytes) ? bytes : null;
  }

  /* lime's asset types are written both upper-case ("IMAGE") and
     lower-case ("image") by different parts of the engine. */
  function typeOf(type) {
    if (type == null || type === '') return 'BINARY';
    var t = String(type).toUpperCase();
    return t === 'MUSIC' ? 'SOUND' : t;
  }

  var memo = Object.create(null);

  /* ---- image decoding -------------------------------------------------
     lime.graphics.Image decodes PNG/JPG bytes through an <img> element, so
     the image only gets its pixel buffer on the browser's next task.  A
     caller that asks for the image in the same tick gets an object whose
     `buffer` is still null, and openfl.display.BitmapData.fromImage() then
     returns null (which used to crash with "Cannot set properties of null
     (setting '__asset')" inside openfl.utils.Assets.getBitmapData).

     Keep one Image per mod file, prime the folders the engine reads late
     (the results screen and a few small shared images), and hand the image
     over only once it is decoded. */

  var imageFiles = Object.create(null);

  function bitmapFromImage(image) {
    var H = (typeof globalThis !== 'undefined' && globalThis.__hx) || window.__hx;
    var BitmapData = H && H['openfl.display.BitmapData'];
    if (!BitmapData || typeof BitmapData.fromImage !== 'function') return null;
    var bitmap = null;
    try { bitmap = BitmapData.fromImage(image); } catch (e) { bitmap = null; }
    if (bitmap) {
      try { bitmap.__asset = true; } catch (e) { /* ignore */ }
    }
    return bitmap;
  }

  function cacheDecodedImage(entry, image) {
    var A = hx('lime.utils.Assets');
    var OA = hx('openfl.utils.Assets');
    var bitmap = bitmapFromImage(image);
    for (var id in entry.ids) {
      try {
        if (A && A.cache && A.cache.image) A.cache.image.set(id, image);
      } catch (e) { /* ignore */ }
      if (bitmap) {
        try {
          if (OA && OA.cache && typeof OA.cache.setBitmapData === 'function') OA.cache.setBitmapData(id, bitmap);
        } catch (e) { /* ignore */ }
      }
    }
  }

  function imageFor(id) {
    var full = resolveModPath(id);
    if (!full) return null;
    var entry = imageFiles[full];
    if (!entry) {
      var bytes = modBytes(id);
      if (!bytes) return null;
      var H = (typeof globalThis !== 'undefined' && globalThis.__hx) || window.__hx;
      var Image = H && H['lime.graphics.Image'];
      if (!Image) return null;
      var image = null;
      try {
        image = new Image();
        var started = image.__fromBytes(bytes, function (decoded) {
          cacheDecodedImage(entry, decoded);
        });
        if (!started) image = null;
      } catch (e) { image = null; }
      if (!image) return null;
      entry = imageFiles[full] = { image: image, ids: Object.create(null) };
    }
    entry.ids[id] = true;
    return entry.image;
  }

  function readyImage(id) {
    var image = imageFor(id);
    return image && image.buffer ? image : null;
  }

  function makeAsset(id, type) {
    var kind = typeOf(type);
    if (kind === 'IMAGE') return readyImage(id);

    var key = kind + '|' + id;
    if (key in memo) return memo[key];
    var bytes = null;
    try { bytes = modBytes(id); } catch (e) { bytes = null; }
    if (!bytes) return null;
    var H = (typeof globalThis !== 'undefined' && globalThis.__hx) || window.__hx;
    var value = null;
    try {
      if (kind === 'SOUND') {
        var AudioBuffer = H && H['lime.media.AudioBuffer'];
        if (AudioBuffer && AudioBuffer.fromBytes) value = AudioBuffer.fromBytes(bytes);
      } else if (kind === 'TEXT') {
        var data = bytesOf(bytes);
        if (data) value = new TextDecoder('utf-8').decode(data);
      } else if (kind === 'BINARY') {
        value = bytes;
      }
    } catch (e) { value = null; }
    if (value != null) memo[key] = value;
    return value;
  }

  function modAssetBytes(id) {
    try { return modBytes(id); } catch (e) { return null; }
  }

  /* ---- folder listing -------------------------------------------------
     animate.FlxAnimateAssets.list() asks the asset front end for every
     asset in a library and keeps the ones under a folder.  This web build
     only registers the "default" library, so folders such as
     shared/images/... come back empty and texture atlases (e.g. Indie
     Cross' animated results screen) never get their frames.  Reimplement
     the listing on top of the loaded mods.zip. */

  var cachedKeys = null;
  var folderCache = Object.create(null);

  function modKeys() {
    var loader = hx('funkin.modding.WebModLoader');
    if (!loader || typeof loader.getModFileSystem !== 'function') return null;
    var fs;
    try { fs = loader.getModFileSystem(); } catch (e) { return null; }
    var files = fs && fs.files ? fs.files.h : null;
    if (!files) return null;
    var keys = Object.keys(files);
    if (cachedKeys && cachedKeys.length === keys.length) return cachedKeys;
    cachedKeys = keys;
    folderCache = Object.create(null);
    return keys;
  }

  function stripModPrefix(key) {
    var slash = key.indexOf('/');
    if (slash < 0) return '';
    var rest = key.slice(slash + 1);
    slash = rest.indexOf('/');
    return slash < 0 ? '' : rest.slice(slash + 1);
  }

  function modFolderFiles(folder, recursive) {
    var cacheKey = (recursive ? 'r|' : 'f|') + folder;
    if (cacheKey in folderCache) return folderCache[cacheKey];
    var keys = modKeys();
    if (!keys) return [];
    var prefix = folder + '/';
    var out = [];
    for (var i = 0; i < keys.length; i++) {
      var rel = stripModPrefix(keys[i]);
      if (!rel || rel.indexOf(prefix) !== 0) continue;
      var rest = rel.slice(prefix.length);
      if (!rest) continue;
      if (!recursive && rest.indexOf('/') >= 0) continue;
      if (out.indexOf(rest) < 0) out.push(rest);
    }
    folderCache[cacheKey] = out;
    return out;
  }

  /* Spritemap folders often ship the same texture as .png and .astc.
     Browsers cannot decode ASTC, so list the PNG first. */
  function pngFirst(a, b) {
    var rank = function (v) { return /\.png$/i.test(v) ? 0 : /\.astc$/i.test(v) ? 2 : 1; };
    var d = rank(a) - rank(b);
    if (d) return d;
    return a < b ? -1 : a > b ? 1 : 0;
  }

  function patchAtlasListing() {
    var F = hx('animate.FlxAnimateAssets');
    if (!F || typeof F.list !== 'function') return false;
    if (F.__gamsListPatched) return true;
    F.__gamsListPatched = true;

    F.list = function (path, type, library, includeSubDirectories) {
      if (typeof path !== 'string' || !path) return [];
      var G = hx('flixel.FlxG');
      var all = null;
      try { all = G && G.assets ? G.assets.list(type) : null; } catch (e) { all = null; }
      if (!all) all = [];

      var colon = path.indexOf(':');
      var base = path.substring(colon + 1);
      var tmp = path.split(':').pop() + '/';
      var result = [];
      for (var i = 0; i < all.length; i++) {
        var v = all[i];
        if (v.indexOf(base) !== 0) continue;
        var short = v.split(tmp).pop();
        if (result.indexOf(short) < 0) result.push(short);
      }

      var lib = colon > 0 ? path.slice(0, colon) : '';
      var rel = colon > 0 ? path.slice(colon + 1) : path;
      var folders = [];
      var marker = 'assets/' + lib + '/';
      if (lib && rel.indexOf(marker) === 0) folders.push(lib + '/' + rel.slice(marker.length));
      if (rel.indexOf('assets/') === 0) folders.push(lib ? lib + '/' + rel.slice(7) : rel.slice(7));
      if (lib) folders.push(lib + '/' + rel);
      folders.push(rel);

      for (var f = 0; f < folders.length; f++) {
        var folder = folders[f];
        if (!folder) continue;
        var children = modFolderFiles(folder, !!includeSubDirectories).slice();
        children.sort(pngFirst);
        for (var c = 0; c < children.length; c++) {
          if (result.indexOf(children[c]) < 0) result.push(children[c]);
        }
      }
      return result;
    };
    return true;
  }

  /* The atlas loader picks the first non-json spritemap file it finds; if
     that is the .astc copy, read the .png one instead. */
  function patchAtlasGraphic() {
    var F = hx('animate.FlxAnimateFrames');
    if (!F || typeof F.getGraphic !== 'function') return false;
    if (F.__gamsGraphicPatched) return true;
    F.__gamsGraphicPatched = true;
    var A = hx('lime.utils.Assets');
    var originalGetGraphic = F.getGraphic;

    F.getGraphic = function (path) {
      if (typeof path === 'string' && /\.astc$/i.test(path)) {
        var png = path.replace(/\.astc$/i, '.png');
        try { if (A && A.exists(png, 'IMAGE')) path = png; } catch (e) { /* ignore */ }
      }
      return originalGetGraphic.call(this, path);
    };
    return true;
  }

  /* The engine only loads the "shared" library (assets/shared/manifest) the
     first time a song is started, via LoadingState.checkLibrary.  Mod menus
     and freeplay popups can ask for shared: assets earlier (for example
     x-pansion's pico story warning).  Ask for the library as soon as mods are
     loaded so the mod-support wrapper can register it and decode its images
     while the preloader is still running. */
  function requestSharedLibrary() {
    if (window.__gamsSharedLibRequested) return;
    var A = hx('lime.utils.Assets');
    if (!A || typeof A.loadLibrary !== 'function') return;
    try {
      if (A.libraries && A.libraries.h && A.libraries.h.shared) {
        window.__gamsSharedLibRequested = true;
        return;
      }
      if (A.libraryPaths && A.libraryPaths.h && !Object.prototype.hasOwnProperty.call(A.libraryPaths.h, 'shared')) return;
    } catch (e) { return; }
    var keys = modKeys();
    if (!keys) return;
    var hasShared = false;
    for (var i = 0; i < keys.length; i++) {
      if (stripModPrefix(keys[i]).indexOf('shared/') === 0) { hasShared = true; break; }
    }
    if (!hasShared) return;
    window.__gamsSharedLibRequested = true;
    try {
      var future = A.loadLibrary('shared');
      if (future && typeof future.onError === 'function') future.onError(function () {});
    } catch (e) { /* ignore */ }
  }

  /* Decoding has to happen before the engine asks for the image.  These
     folders are small (a couple of MB) and are only read at the results
     screen or from gameplay scripts, so start decoding them as soon as the
     mods finish loading. */
  function primeSharedImages() {
    var loader = hx('funkin.modding.WebModLoader');
    var fs = modFileSystem();
    if (!loader || !fs) return false;
    var ids = [];
    try { ids = loader.getLoadedModIds() || []; } catch (e) { ids = []; }
    if (!ids.length) return false;

    requestSharedLibrary();

    var keys = Object.keys(fs.files.h);
    var primed = 0;
    for (var i = 0; i < keys.length; i++) {
      var rel = stripModPrefix(keys[i]);
      if (!rel || rel.indexOf('shared/images/') !== 0) continue;
      if (!/\.png$/i.test(rel)) continue;
      var rest = rel.slice('shared/images/'.length);
      var keep = rest.indexOf('/') < 0
        || rest.indexOf('resultScreen/') === 0
        || rest.indexOf('hiddenContent/') === 0;
      if (!keep) continue;

      var assetRel = 'assets/' + rel;
      var candidates = [rel, assetRel, 'shared:' + assetRel];
      for (var c = 0; c < candidates.length; c++) {
        try { imageFor(candidates[c]); } catch (e) { /* ignore */ }
      }
      primed++;
    }
    if (primed) console.log('[gams] priming ' + primed + ' shared image(s)');
    return true;
  }

  function startPriming() {
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (primeSharedImages() || tries > 2400) clearInterval(timer);
    }, 250);
  }

  function install() {
    var A = hx('lime.utils.Assets');
    if (!A || typeof A.getAsset !== 'function' || typeof A.exists !== 'function') return false;

    if (!window.__gamsPrimeStarted) {
      window.__gamsPrimeStarted = true;
      startPriming();
    }

    if (A.__gamsAssetFallbackInstalled) {
      patchAtlasListing();
      patchAtlasGraphic();
      return true;
    }
    A.__gamsAssetFallbackInstalled = true;

    var originalExists = A.exists;
    var originalGet = A.getAsset;

    /* Both lime and openfl decide "is this readable right now?" from their
       library objects, and neither one knows about the loaded mods. */
    if (typeof A.isLocal === 'function') {
      var originalIsLocal = A.isLocal;
      A.isLocal = function (id, type, useCache) {
        var result = false;
        try { result = originalIsLocal.apply(this, arguments); } catch (e) { result = false; }
        if (result) return true;
        return typeof id === 'string' && modFileExists(id);
      };
    }

    var OA = hx('openfl.utils.Assets');
    if (OA && typeof OA.isLocal === 'function') {
      var originalOpenflIsLocal = OA.isLocal;
      OA.isLocal = function (id, type, useCache) {
        var result = false;
        try { result = originalOpenflIsLocal.apply(this, arguments); } catch (e) { result = false; }
        if (result) return true;
        return typeof id === 'string' && modFileExists(id);
      };
    }

    /* openfl's getBitmapData builds a BitmapData from whatever Image lime
       returns.  For a mod image that lime has not decoded yet the Image has
       no buffer, fromImage() returns null and the original code then throws
       while stamping __asset on it.  Read the mod file ourselves and only
       answer once the decode finished. */
    if (OA && typeof OA.getBitmapData === 'function' && !OA.__gamsBitmapDataPatched) {
      OA.__gamsBitmapDataPatched = true;
      var originalBitmapData = OA.getBitmapData;
      OA.getBitmapData = function (id, useCache, allowCompressedTextures) {
        /* A mod folder often ships texture.png next to texture.astc.  The
           original lookup silently swaps in the ASTC copy; those files are
           fine on mobile GPUs but can be stale or malformed here, so keep
           the PNG for mod files and let ASTC serve only the base game. */
        var modPng = typeof id === 'string' && /\.png$/i.test(id) && modFileExists(id);
        var value = null;
        try {
          value = originalBitmapData.call(this, id, useCache, modPng ? false : allowCompressedTextures);
        } catch (e) { value = null; }
        if (value != null) return value;
        if (typeof id === 'string') {
          try {
            var image = readyImage(id);
            if (image) {
              var bitmap = bitmapFromImage(image);
              if (bitmap) {
                try {
                  if (useCache !== false && OA.cache && typeof OA.cache.get_enabled === 'function' && OA.cache.get_enabled()) {
                    OA.cache.setBitmapData(id, bitmap);
                  }
                } catch (e) { /* ignore */ }
                return bitmap;
              }
            }
          } catch (e) { /* ignore */ }
        }
        return null;
      };
    }

    A.exists = function (id, type) {
      var result = false;
      try { result = originalExists.apply(this, arguments); } catch (e) { result = false; }
      if (result) return true;
      return typeof id === 'string' && modFileExists(id);
    };

    A.getAsset = function (id, type, useCache) {
      /* If the engine thinks this asset exists but cannot hand it over
         synchronously, skip its error branch and use the mod file directly.
         The engine checks the library's own isLocal(), not Assets.isLocal(),
         so ask the library directly; otherwise its original lookup logs an
         "exists, but only asynchronously" error before we fall back. */
      if (typeof id === 'string') {
        try {
          var colon = id.indexOf(':');
          var libraryName = id.substring(0, colon);
          var symbolName = id.substring(colon + 1);
          var library = A.getLibrary(libraryName);
          if (library) {
            var present = false;
            try { present = library.exists(symbolName, type); } catch (e) { present = false; }
            var readable = true;
            if (present) {
              try { readable = library.isLocal(symbolName, type); } catch (e) { readable = true; }
            }
            if (present && !readable) {
              var mod = makeAsset(id, type);
              if (mod != null) return mod;
            }
          } else if (modFileExists(id)) {
            var orphan = makeAsset(id, type);
            if (orphan != null) return orphan;
          }
        } catch (e) { /* ignore */ }
      }
      var value = null;
      try { value = originalGet.apply(this, arguments); } catch (e) { value = null; }
      if (value != null) return value;
      if (typeof id === 'string') {
        try { var fallback = makeAsset(id, type); if (fallback != null) return fallback; } catch (e) { /* ignore */ }
      }
      return value;
    };

    patchAtlasListing();
    patchAtlasGraphic();
    installSoundCompleteFix();
    return true;
  }

  if (!install()) {
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (install() || tries > 30000) clearInterval(timer);
    }, 50);
  } else {
    /* animate.* may register a moment after lime.utils.Assets. */
    var listTries = 0;
    var listTimer = setInterval(function () {
      listTries++;
      var a = patchAtlasListing();
      var b = patchAtlasGraphic();
      var c = installSoundCompleteFix();
      if ((a && b && c) || listTries > 1200) clearInterval(listTimer);
    }, 50);
  }
})();

/* Re-run Polymod's scripted-class import validation once the game reaches its
 * first real state. On web, mod scripts finish registering asynchronously after
 * Polymod's one-time validation pass, so imports of other scripted classes
 * (e.g. a song importing a mod's dialogue class) stay unresolved and fail at
 * runtime. All classes are registered by the time the title/main menu appears. */
(function () {
  if (window.__gamsScriptImportFix) return;
  window.__gamsScriptImportFix = true;
  var lastCount = -1, stable = 0;
  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    var classes = (typeof globalThis !== 'undefined' && globalThis.__hx) || window.__hx;
    if (!classes) return;
    var PIE = classes['polymod.hscript._internal.PolymodInterpEx'];
    var G = classes['flixel.FlxG'];
    if (!PIE || !PIE._scriptClassDescriptors || !G || typeof G.get_state !== 'function') {
      if (tries > 6000) clearInterval(timer);
      return;
    }
    var state = null;
    try { state = G.get_state(); } catch (e) {}
    if (!state || !state.__class__) return;
    var stateName = state.__class__.__name__ || '';
    if (!/TitleState|MainMenuState|PlayState/.test(stateName)) return;
    var count = Object.keys(PIE._scriptClassDescriptors.h).length;
    if (count === 0) return;
    if (count === lastCount) stable++; else { lastCount = count; stable = 0; }
    if (stable < 2) return;
    try { PIE.validateImports(); } catch (e) { /* ignore */ }
    clearInterval(timer);
  }, 300);
})();
