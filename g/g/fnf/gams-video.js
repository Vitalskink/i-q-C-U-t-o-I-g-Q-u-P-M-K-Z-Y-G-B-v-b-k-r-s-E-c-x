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

  function install() {
    var NetStream = hx('openfl.net.NetStream');
    if (!NetStream || !NetStream.prototype || typeof NetStream.prototype.play !== 'function') return false;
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
