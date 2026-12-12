(function () {
  // Raw HTML is never a media/API escape hatch. Markdown is rendered below
  // through an inert template and a second, attribute-by-attribute DOM allowlist.
  marked.use({ gfm: true, breaks: true, renderer: { html: function () { return ''; } } });

  // Keep selection/copy native, but secondary clicks must have no menu or
  // selection side effect. Do not intercept keyboard editing shortcuts.
  document.addEventListener('contextmenu', function (event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  ['pointerdown', 'mousedown', 'mouseup'].forEach(function (type) {
    document.addEventListener(type, function (event) {
      if (event.button === 2 || (event.button === 0 && event.ctrlKey)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  });

  var root = document.getElementById('messages');

  function el(tag, cls) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    return e;
  }

  function httpsURL(value) {
    if (!value || /[\u0000-\u0020\u007f\\]/.test(value)) return null;
    try {
      var url = new URL(value);
      var host = url.hostname.toLowerCase();
      if (url.protocol !== 'https:' || url.username || url.password ||
          (url.port && url.port !== '443') || !host.includes('.') ||
          /[:\[\]]/.test(host) || /^[\d.]+$/.test(host) ||
          /\.(localhost|local|internal|lan|home)$/.test(host)) return null;
      return url;
    } catch (_) { return null; }
  }

  function paperMediaHost(host) {
    return host === 'arxiv.org' || host.endsWith('.arxiv.org') ||
      host === 'alphaxiv.org' || host === 'assets.alphaxiv.org' ||
      host === 'paper-assets.alphaxiv.org' || host.endsWith('.assets.alphaxiv.org') ||
      host.endsWith('.github.io') || host === 'raw.githubusercontent.com';
  }

  function imageURL(value) {
    var url = httpsURL(value);
    return url && (paperMediaHost(url.hostname) || url.hostname === 'i.ytimg.com' ||
      url.hostname === 'img.youtube.com') ? url : null;
  }

  function sourceLink(url) {
    var link = el('a', 'media-source');
    link.href = url.href;
    link.rel = 'noopener noreferrer';
    link.referrerPolicy = 'no-referrer';
    link.textContent = '来源：' + url.hostname + url.pathname;
    link.title = url.href;
    return link;
  }

  function imagePreview(node, insideLink) {
    var url = imageURL(node.getAttribute('src'));
    var label = node.getAttribute('alt') || '论文图片';
    if (!url) {
      var blocked = el('span', 'media-blocked');
      blocked.textContent = '[图片未加载：' + label + '（仅允许可信 HTTPS 来源）]';
      return blocked;
    }
    var wrapper = el('span', 'paper-media');
    var image = el('img', 'paper-image');
    image.alt = label;
    image.loading = 'lazy';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.src = url.href;
    wrapper.appendChild(image);
    var caption = el('span', 'media-caption');
    caption.textContent = label + ' · ';
    if (insideLink) caption.appendChild(document.createTextNode('来源：' + url.hostname + url.pathname));
    else caption.appendChild(sourceLink(url));
    wrapper.appendChild(caption);
    return wrapper;
  }

  function videoInfo(url) {
    if (paperMediaHost(url.hostname) && /\.(mp4|webm)$/i.test(url.pathname)) return { kind: 'file' };
    if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'].includes(url.hostname)) {
      var id = url.hostname === 'youtu.be' ? url.pathname.slice(1) :
        (url.pathname === '/watch' ? url.searchParams.get('v') :
          (/^\/(shorts|embed)\/([^/]+)$/.exec(url.pathname) || [])[2]);
      if (/^[A-Za-z0-9_-]{11}$/.test(id || '')) return { kind: 'youtube', id: id };
    }
    if (['vimeo.com', 'www.vimeo.com'].includes(url.hostname) && /^\/\d+\/?$/.test(url.pathname)) {
      return { kind: 'external' };
    }
    return null;
  }

  function videoPreview(url, info, label) {
    var wrapper = el('span', 'paper-media paper-video');
    var title = el('span', 'media-caption');
    title.textContent = label || '论文演示视频';
    wrapper.appendChild(title);
    if (info.kind !== 'external') {
      var button = el('button', 'media-load');
      button.type = 'button';
      button.textContent = info.kind === 'file' ? '加载视频（不自动播放）' : '加载 YouTube 缩略图（在来源网站观看）';
      button.addEventListener('click', function () {
        // No src, poster, iframe, or remote request exists before this click.
        var media;
        if (info.kind === 'file') {
          media = el('video', 'paper-player');
          media.controls = true;
          media.preload = 'none';
          media.playsInline = true;
          media.autoplay = false;
          media.setAttribute('referrerpolicy', 'no-referrer');
          media.src = url.href;
        } else {
          media = el('img', 'paper-image');
          media.alt = 'YouTube 视频缩略图；请在来源网站观看';
          media.referrerPolicy = 'no-referrer';
          media.src = 'https://i.ytimg.com/vi/' + info.id + '/hqdefault.jpg';
        }
        button.replaceWith(media);
      }, { once: true });
      wrapper.appendChild(button);
    } else {
      var notice = el('span', 'media-caption');
      notice.textContent = '外部视频：请在来源网站观看（不嵌入网页）';
      wrapper.appendChild(notice);
    }
    wrapper.appendChild(sourceLink(url));
    return wrapper;
  }

  var markdownTags = new Set(('p br hr h1 h2 h3 h4 h5 h6 blockquote ul ol li pre code strong em del ' +
    'table thead tbody tfoot tr th td a img input').split(' '));
  var dropTags = new Set('script style iframe object embed svg math template form meta link base video audio source track'.split(' '));

  function cleanNode(node, insideLink) {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent);
    if (node.nodeType !== Node.ELEMENT_NODE) return document.createDocumentFragment();
    var tag = node.localName.toLowerCase();
    if (dropTags.has(tag) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return document.createDocumentFragment();
    if (tag === 'img') return imagePreview(node, insideLink);
    var raw = tag === 'a' ? node.getAttribute('href') : null;
    var url = raw ? httpsURL(raw) : null;
    // Native code resolves symlinks and checks project membership on the actual click.
    if (!url && raw && !insideLink && /^(?:\/(?!\/)|\.\/)[^?#\\\x00-\x1f]+\.[\w-]+(?:#(?:L\d+(?:-L?\d+)?|P\d+))?$/.test(raw)) {
      try {
        var pieces = raw.split('#');
        url = new URL('f-project://open/' + encodeURIComponent(decodeURIComponent(pieces[0])) + (pieces[1] ? '#' + pieces[1] : ''));
      } catch (error) { url = null; }
    }
    var info = url && url.protocol === 'https:' && !insideLink ? videoInfo(url) : null;
    if (info) return videoPreview(url, info, node.textContent);
    var result = markdownTags.has(tag) && (tag !== 'a' || (url && !insideLink)) ? el(tag) : document.createDocumentFragment();
    if (tag === 'input') {
      if (node.getAttribute('type') !== 'checkbox') return document.createDocumentFragment();
      result.type = 'checkbox';
      result.disabled = true;
      result.checked = node.hasAttribute('checked');
      return result;
    }
    if (tag === 'a' && url && !insideLink) {
      result.href = url.href;
      result.rel = 'noopener noreferrer';
      result.referrerPolicy = 'no-referrer';
    }
    if (result.nodeType === Node.ELEMENT_NODE) {
      if (node.hasAttribute('title')) result.title = node.getAttribute('title');
      if (tag === 'ol' && /^\d{1,8}$/.test(node.getAttribute('start') || '')) result.setAttribute('start', node.getAttribute('start'));
      if ((tag === 'td' || tag === 'th') && /^(left|center|right)$/.test(node.getAttribute('align') || '')) result.setAttribute('align', node.getAttribute('align'));
      if (tag === 'code' && /^language-[a-z0-9_+-]{1,40}$/i.test(node.className)) result.className = node.className;
    }
    Array.from(node.childNodes).forEach(function (child) { result.appendChild(cleanNode(child, insideLink || tag === 'a')); });
    return result;
  }

  function renderMarkdown(content, text) {
    // A template is inert (unlike inserting marked output into the live page).
    // Never move untrusted nodes/attributes into the document, even if marked
    // changes its HTML escaping or a future renderer emits unexpected markup.
    var template = document.createElement('template');
    template.innerHTML = marked.parse(text || '');
    Array.from(template.content.childNodes).forEach(function (node) { content.appendChild(cleanNode(node, false)); });
  }

  function scrollToBottom(force) {
    var doc = document.scrollingElement;
    var remain = doc.scrollHeight - window.scrollY - window.innerHeight;
    if (force || remain < 180) window.scrollTo(0, doc.scrollHeight);
  }

  function addUser(text, images, files) {
    var msg = el('div', 'msg user');
    var bubble = el('div', 'bubble');
    (files || []).forEach(function (name) {
      if (typeof name !== 'string' || !name) return;
      var file = el('span', 'bubble-file');
      file.textContent = name;
      file.title = name;
      bubble.appendChild(file);
    });
    (images || []).forEach(function (src) {
      if (typeof src !== 'string' || src.indexOf('data:image/') !== 0) return;
      var image = el('img', 'bubble-image');
      image.src = src;
      image.alt = '附加图片';
      image.loading = 'lazy';
      bubble.appendChild(image);
    });
    if (text) {
      var paragraph = el('span', 'bubble-text');
      paragraph.textContent = text;
      bubble.appendChild(paragraph);
    }
    msg.appendChild(bubble);
    root.appendChild(msg);
    scrollToBottom(true);
  }

  function addGeneratedImage(id, preview) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) return;
    var msg = el('div', 'msg assistant');
    var link = el('a', 'generated-image');
    link.href = 'f-image://' + id;
    if (typeof preview === 'string' && preview.indexOf('data:image/') === 0) {
      var image = el('img', 'bubble-image');
      image.src = preview;
      image.alt = '查看原图';
      image.loading = 'lazy';
      link.appendChild(image);
    } else {
      link.textContent = '查看原图';
    }
    msg.appendChild(link);
    root.appendChild(msg);
    scrollToBottom(false);
  }

  function addAssistant(text) {
    var msg = el('div', 'msg assistant');
    var content = el('div', 'content');
    renderMarkdown(content, text);
    msg.appendChild(content);
    root.appendChild(msg);
  }

  // 进度行：只在关键节点出现，例如“正在思考…”或“正在运行命令…”。
  var activity = null;
  var activityText = null;

  function clearActivity() {
    if (activity && activity.parentNode) activity.parentNode.removeChild(activity);
    activity = null;
    activityText = null;
  }

  function setActivity(text) {
    if (!text) { clearActivity(); return; }
    if (!activity) {
      activity = el('div', 'activity');
      activity.setAttribute('role', 'status');
      activity.setAttribute('aria-live', 'polite');
      var dots = el('span', 'activity-dots');
      for (var i = 0; i < 3; i++) dots.appendChild(el('i'));
      activityText = el('span', 'activity-text');
      activity.appendChild(dots);
      activity.appendChild(activityText);
    }
    activityText.textContent = text;
    // 新消息可能已经追加在后面，把进度行放回末尾。
    root.appendChild(activity);
    scrollToBottom(false);
  }

  window.F = {
    ready: true,

    setTheme: function (theme) {
      document.documentElement.classList.toggle("theme-dark", theme === "dark");
      document.documentElement.style.colorScheme = theme === "dark" ? "dark" : "light";
    },

    setMessages: function (list) {
      clearActivity();
      root.innerHTML = '';
      (list || []).forEach(function (m) {
        if (m.role === 'user') addUser(m.text, m.images, m.files);
        else if (m.role === 'image') addGeneratedImage(m.id, m.preview);
        else if (m.role === 'assistant') addAssistant(m.text);
      });
      requestAnimationFrame(function () { scrollToBottom(true); });
    },

    addUser: addUser,
    addGeneratedImage: addGeneratedImage,
    addUpdateNotice: function (text) { addAssistant(text); scrollToBottom(true); },
    setActivity: setActivity,
    clearActivity: clearActivity,

    // Native code publishes one completed answer after agent_settled.
    endAssistant: function (text) {
      clearActivity();
      addAssistant(text);
      scrollToBottom(false);
    },

    showError: function (text) {
      var d = el('div', 'error');
      d.textContent = text;
      root.appendChild(d);
      scrollToBottom(true);
    },

    showCapacityReached: function (detail, summary) {
      var n = el('details', 'notice');
      var title = el('summary', 'notice-title');
      title.textContent = summary || '模型额度不足，请切换模型';
      n.appendChild(title);
      if (detail) {
        var d = el('div', 'notice-detail');
        d.textContent = detail;
        n.appendChild(d);
      }
      root.appendChild(n);
      scrollToBottom(true);
    }
  };
})();
