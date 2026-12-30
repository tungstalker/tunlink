/**
 * Shared mobile-safe media validation, image transcoding & upload helper.
 * Used by both /chat and /mobile-ai so Android WebViews / Photo Pickers
 * handle extensionless content:// URIs, HEIC/large camera photos, and
 * JSON base64 uploads reliably without silent failures.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.TunLinkMobileMedia = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  var MEDIA_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif|jfif|mp4|m4v|webm|mov|mkv|ogv)$/i;
  var VIDEO_EXT_RE = /\.(mp4|m4v|webm|mov|mkv|ogv)$/i;
  var TRANSCODE_EXT_RE = /\.(heic|heif|bmp|tiff?)$/i;
  var TRANSCODE_MIME_RE = /image\/(bmp|x-ms-bmp|tiff|svg\+xml|heic|heif)/i;
  var MAX_SIDE = 2048;
  var DEFAULT_MAX_JSON_BYTES = 10 * 1024 * 1024;
  var DEFAULT_ENDPOINT = '/api/chat/attachments/upload';
  var JPEG_QUALITY = 0.88;

  function isAcceptedMediaFile(file) {
    if (!file) return false;
    var type = String(file.type || '');
    var name = String(file.name || '');
    if (/^image\//i.test(type) || /^video\//i.test(type)) return true;
    if (name && MEDIA_EXT_RE.test(name)) return true;
    if (Number(file.size) > 0 && (!type || type === 'application/octet-stream')) return true;
    return false;
  }

  function isVideoMediaFile(file) {
    if (!file) return false;
    var type = String(file.type || '');
    var name = String(file.name || '');
    return /^video\//i.test(type) || (Boolean(name) && VIDEO_EXT_RE.test(name));
  }

  function shouldTranscodeImage(file) {
    if (!file || isVideoMediaFile(file)) return false;
    var type = String(file.type || '');
    var name = String(file.name || '');
    if (Number(file.size) > 3.5 * 1024 * 1024) return true;
    if (TRANSCODE_MIME_RE.test(type)) return true;
    if (name && TRANSCODE_EXT_RE.test(name)) return true;
    if (!type || type === 'application/octet-stream') return true;
    return false;
  }

  function computeScaledDimensions(width, height, maxSide) {
    var cap = Number.isFinite(Number(maxSide)) && Number(maxSide) > 0 ? Number(maxSide) : MAX_SIDE;
    var w = Math.round(Number(width) || 0);
    var h = Math.round(Number(height) || 0);
    if (w <= 0 || h <= 0) return { width: 1, height: 1 };
    var longest = Math.max(w, h);
    if (longest <= cap) return { width: w, height: h };
    var ratio = cap / longest;
    return {
      width: Math.max(1, Math.round(w * ratio)),
      height: Math.max(1, Math.round(h * ratio))
    };
  }

  function fallbackNormalized(file) {
    var isVid = isVideoMediaFile(file);
    var name = (file && file.name) || (isVid ? 'clip.mp4' : 'photo.jpg');
    var mimeType = (file && file.type) || (isVid ? 'video/mp4' : 'image/jpeg');
    return { blob: file, name: name, mimeType: mimeType };
  }

  function normalizeImageForMobileUpload(file) {
    return new Promise(function (resolve) {
      if (!file) {
        resolve({ blob: null, name: 'photo.jpg', mimeType: 'image/jpeg' });
        return;
      }
      if (!shouldTranscodeImage(file)) {
        resolve(fallbackNormalized(file));
        return;
      }
      var hasDOM = typeof Image !== 'undefined' &&
        typeof document !== 'undefined' &&
        typeof document.createElement === 'function' &&
        typeof URL !== 'undefined' &&
        typeof URL.createObjectURL === 'function';
      if (!hasDOM) {
        resolve(fallbackNormalized(file));
        return;
      }

      var objectURL = '';
      var settled = false;
      var finish = function (result) {
        if (settled) return;
        settled = true;
        if (objectURL) {
          try { URL.revokeObjectURL(objectURL); } catch (_ignored) {}
          objectURL = '';
        }
        resolve(result);
      };

      try {
        objectURL = URL.createObjectURL(file);
        var img = new Image();
        img.onload = function () {
          try {
            var srcW = img.naturalWidth || img.width || 1;
            var srcH = img.naturalHeight || img.height || 1;
            var dims = computeScaledDimensions(srcW, srcH, MAX_SIDE);
            var canvas = document.createElement('canvas');
            canvas.width = dims.width;
            canvas.height = dims.height;
            var ctx = canvas.getContext('2d');
            if (!ctx) {
              finish(fallbackNormalized(file));
              return;
            }
            ctx.drawImage(img, 0, 0, dims.width, dims.height);
            var outMime = /^image\/png$/i.test(String(file.type || '')) ? 'image/png' : 'image/jpeg';
            var ext = outMime === 'image/png' ? '.png' : '.jpg';
            var baseName = String(file.name || 'photo').replace(/\.[^.]+$/, '') || 'photo';
            var outName = baseName + ext;
            canvas.toBlob(function (blob) {
              if (blob && blob.size > 0) {
                finish({ blob: blob, name: outName, mimeType: outMime });
              } else {
                finish(fallbackNormalized(file));
              }
            }, outMime, JPEG_QUALITY);
          } catch (_e) {
            finish(fallbackNormalized(file));
          }
        };
        img.onerror = function () {
          finish(fallbackNormalized(file));
        };
        img.src = objectURL;
      } catch (_e) {
        finish(fallbackNormalized(file));
      }
    });
  }

  function readBlobAsDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      if (typeof FileReader === 'undefined') {
        if (blob && typeof blob.arrayBuffer === 'function') {
          blob.arrayBuffer().then(function (ab) {
            var bytes = new Uint8Array(ab);
            var bin = '';
            for (var i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
            var mime = (blob && blob.type) || 'application/octet-stream';
            resolve('data:' + mime + ';base64,' + (typeof btoa === 'function' ? btoa(bin) : Buffer.from(bytes).toString('base64')));
          }, reject);
          return;
        }
        reject(new Error('FileReader unavailable'));
        return;
      }
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(reader.error || new Error('FileReader error')); };
      reader.readAsDataURL(blob);
    });
  }

  async function readBinaryBody(blob) {
    if (blob && typeof blob.arrayBuffer === 'function') {
      try {
        return await blob.arrayBuffer();
      } catch (_e) {}
    }
    if (typeof FileReader !== 'undefined' && blob) {
      try {
        return await new Promise(function (resolve, reject) {
          var reader = new FileReader();
          reader.onload = function () { resolve(reader.result); };
          reader.onerror = function () { reject(reader.error || new Error('FileReader error')); };
          reader.readAsArrayBuffer(blob);
        });
      } catch (_e) {}
    }
    return blob;
  }

  async function parseJsonResponse(resp) {
    try {
      if (typeof resp.json === 'function') {
        var cloned = typeof resp.clone === 'function' ? resp.clone() : null;
        try {
          return await resp.json();
        } catch (_e) {
          if (cloned && typeof cloned.text === 'function') {
            var t = await cloned.text();
            return t ? { error: t } : {};
          }
          return {};
        }
      }
      if (typeof resp.text === 'function') {
        var txt = await resp.text();
        return txt ? JSON.parse(txt) : {};
      }
    } catch (_e) {}
    return {};
  }

  async function uploadMediaAttachment(file, opts) {
    var options = opts || {};
    var fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    var endpoint = options.endpoint || DEFAULT_ENDPOINT;
    var extraHeaders = options.extraHeaders || {};
    var maxJsonBytes = Number(options.maxJsonBytes) > 0 ? Number(options.maxJsonBytes) : DEFAULT_MAX_JSON_BYTES;

    if (!file || !fetchImpl) {
      return { ok: false, status: 0, attachment: null, error: 'Tải tệp thất bại' };
    }

    try {
      var isVideo = isVideoMediaFile(file);
      var blob = file;
      var name = file.name || (isVideo ? 'clip.mp4' : 'photo.jpg');
      var mimeType = file.type || (isVideo ? 'video/mp4' : 'image/jpeg');

      if (!isVideo) {
        var normalized = await normalizeImageForMobileUpload(file);
        if (normalized && normalized.blob) {
          blob = normalized.blob;
          name = normalized.name || name;
          mimeType = normalized.mimeType || mimeType;
        }
      }

      var resp;
      if (!isVideo && Number(blob.size || 0) <= maxJsonBytes) {
        var dataBase64 = await readBlobAsDataUrl(blob);
        var jsonHeaders = Object.assign({}, extraHeaders, {
          'Content-Type': 'application/json'
        });
        resp = await fetchImpl(endpoint, {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify({
            name: name,
            mimeType: mimeType,
            dataBase64: dataBase64
          })
        });
      } else {
        var sep = endpoint.indexOf('?') === -1 ? '?' : '&';
        var binaryUrl = endpoint + sep + 'name=' + encodeURIComponent(name) + '&mimeType=' + encodeURIComponent(mimeType);
        var binaryHeaders = Object.assign({}, extraHeaders, {
          'Content-Type': mimeType || 'application/octet-stream',
          'X-Attachment-Name': encodeURIComponent(name),
          'X-Attachment-Mime': mimeType || ''
        });
        var binaryBody = await readBinaryBody(blob);
        resp = await fetchImpl(binaryUrl, {
          method: 'POST',
          headers: binaryHeaders,
          body: binaryBody
        });
      }

      var data = await parseJsonResponse(resp);
      var status = Number(resp && resp.status) || 0;
      if (resp && resp.ok && (data.attachment || data.id || data.ok)) {
        return {
          ok: true,
          status: status || 200,
          attachment: data.attachment || data,
          error: ''
        };
      }
      return {
        ok: false,
        status: status,
        attachment: null,
        error: (data && data.error) || 'Tải tệp thất bại'
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        attachment: null,
        error: (err && err.message) || 'Tải tệp thất bại'
      };
    }
  }

  return {
    isAcceptedMediaFile: isAcceptedMediaFile,
    isVideoMediaFile: isVideoMediaFile,
    shouldTranscodeImage: shouldTranscodeImage,
    computeScaledDimensions: computeScaledDimensions,
    normalizeImageForMobileUpload: normalizeImageForMobileUpload,
    readBlobAsDataUrl: readBlobAsDataUrl,
    uploadMediaAttachment: uploadMediaAttachment
  };
}));
