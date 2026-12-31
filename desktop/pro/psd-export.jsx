/* Photoshop 2026 ExtendScript (ES3). Only the bridge's temporary PSD/PSB is opened. */
(function () {
    var prevDialogs = app.displayDialogs;
    var prevRulerUnits = app.preferences.rulerUnits;
    var prevDocCount = app.documents.length;
    var prevActiveDoc = prevDocCount ? app.activeDocument : null;
    var prevActiveId = prevActiveDoc ? prevActiveDoc.id : null;
    var workDoc = null, dupDoc = null, job = null, manifest = null;
    var flags = {}, all = [], warnings = [], units = [];
    var profile = "sRGB IEC61966-2.1";

    function hex4(n) { return ("0000" + n.toString(16)).slice(-4); }
    function quote(s) {
        return '"' + s.replace(/[\x00-\x1f"\\]/g, function (c) {
            var codes = { '"': '\\"', '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' };
            return codes[c] || "\\u" + hex4(c.charCodeAt(0));
        }) + '"';
    }
    function toJson(value) {
        var t = typeof value, out = [], i, k;
        if (value === null) return "null";
        if (t === "string") return quote(value);
        if (t === "number") return isFinite(value) ? String(value) : "null";
        if (t === "boolean") return String(value);
        if (value instanceof Array) {
            for (i = 0; i < value.length; i++) out.push(toJson(value[i]));
            return "[" + out.join(",") + "]";
        }
        for (k in value) if (value.hasOwnProperty(k)) out.push(quote(k) + ":" + toJson(value[k]));
        return "{" + out.join(",") + "}";
    }
    function parseJson(src) {
        var i = 0;
        var escapes = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
        function ws() { for (; /[ \n\r\t]/.test(src.charAt(i)); i++) {} }
        function bad() { throw new Error("Invalid job JSON at " + i); }
        function str() {
            var s = "", c, h;
            for (i++; i < src.length;) {
                c = src.charAt(i++);
                if (c === '"') return s;
                if (c === "\\") {
                    c = src.charAt(i++);
                    if (c === "u") {
                        h = src.substr(i, 4);
                        if (!/^[a-fA-F0-9]{4}$/.test(h)) bad();
                        s += String.fromCharCode(parseInt(h, 16)); i += 4;
                    } else {
                        if (!escapes.hasOwnProperty(c)) bad();
                        s += escapes[c];
                    }
                } else {
                    if (c.charCodeAt(0) < 32) bad();
                    s += c;
                }
            }
            bad();
        }
        function value(depth) {
            var c, o, k, m, isArr;
            if (depth > 32) bad();
            ws();
            c = src.charAt(i);
            if (c === '"') return str();
            if (c === "{" || c === "[") {
                i++;
                isArr = c === "[";
                o = isArr ? [] : {};
                c = isArr ? "]" : "}";
                ws();
                if (src.charAt(i) === c) { i++; return o; }
                for (;;) {
                    ws();
                    if (isArr) o.push(value(depth + 1));
                    else {
                        if (src.charAt(i) !== '"') bad();
                        k = str(); ws();
                        if (src.charAt(i++) !== ":" || k === "__proto__" || k === "constructor" || k === "prototype") bad();
                        o[k] = value(depth + 1);
                    }
                    ws();
                    if (src.charAt(i) === c) { i++; return o; }
                    if (src.charAt(i++) !== ",") bad();
                }
            }
            if (src.substr(i, 4) === "true") { i += 4; return true; }
            if (src.substr(i, 5) === "false") { i += 5; return false; }
            if (src.substr(i, 4) === "null") { i += 4; return null; }
            m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(src.slice(i));
            if (!m) bad();
            i += m[0].length;
            return Number(m[0]);
        }
        var result = value(0);
        ws();
        if (i !== src.length) bad();
        return result;
    }
    function readJob(file) {
        file.encoding = "UTF-8";
        if (!file.open("r")) throw new Error("Cannot open job JSON");
        try { return parseJson(file.read().replace(/^\uFEFF/, "")); }
        finally { file.close(); }
    }
    function writeManifest(result) {
        var dest = new File(job.manifestFile);
        var temp = new File(job.manifestFile + ".tmp");
        temp.encoding = "UTF-8";
        if (!temp.open("w")) throw new Error("Cannot create manifest");
        try { if (!temp.write(toJson(result))) throw new Error("Cannot write manifest"); }
        finally { if (!temp.close()) throw new Error("Cannot close manifest"); }
        if (!temp.rename(dest.name)) throw new Error("Cannot publish manifest");
    }

    function enumName(x) { return String(x).replace(/^.*\./, ""); }
    function message(e) { return String(e.message || e) + (e.line ? " (JSX line " + e.line + ")" : ""); }
    function flag(desc, key, fallback) {
        var id = stringIDToTypeID(key);
        return desc.hasKey(id) ? desc.getBoolean(id) : fallback;
    }
    function getLayerMetaById(layerId) {
        var ref = new ActionReference();
        ref.putIdentifier(charIDToTypeID("Lyr "), layerId);
        var d = executeActionGet(ref);
        var fill = stringIDToTypeID("fillOpacity");
        return {
            hasMask: flag(d, "hasUserMask", false) && flag(d, "userMaskEnabled", true),
            hasVectorMask: flag(d, "hasVectorMask", false) && flag(d, "vectorMaskEnabled", true),
            hasEffects: d.hasKey(stringIDToTypeID("layerEffects")) && flag(d, "layerFXVisible", true),
            fillOpacity: d.hasKey(fill) ? d.getInteger(fill) : 255,
            grouped: flag(d, "group", false),
            artboard: flag(d, "artboardEnabled", false)
        };
    }
    var adjustments = "|BRIGHTNESSCONTRAST|LEVELS|CURVES|EXPOSURE|VIBRANCE|HUESATURATION|COLORBALANCE|BLACKANDWHITE|PHOTOFILTER|CHANNELMIXER|COLORLOOKUP|INVERSION|INVERT|POSTERIZE|THRESHOLD|GRADIENTMAP|SELECTIVECOLOR|";
    function isAdjustmentLayer(layer) {
        return layer.typename === "ArtLayer" && adjustments.indexOf("|" + enumName(layer.kind) + "|") >= 0;
    }
    function grouped(layer) {
        if (layer.typename === "ArtLayer") return layer.grouped === true;
        return getLayerMetaById(layer.id).grouped;
    }
    function wasVisible(layer) { return flags["l" + layer.id]; }
    function snapshot(container) {
        for (var i = 0; i < container.layers.length; i++) {
            var l = container.layers[i];
            flags["l" + l.id] = l.visible;
            all.push(l);
            if (l.typename === "LayerSet") snapshot(l);
        }
    }
    function showLayer(layer, shown, expand) {
        layer.visible = true;
        shown.push(layer);
        if (!expand || layer.typename !== "LayerSet") return;
        for (var i = 0; i < layer.layers.length; i++) {
            var child = layer.layers[i];
            if (wasVisible(child)) showLayer(child, shown, true);
        }
    }
    function blendsAcrossLayers(group) {
        for (var i = 0; i < group.layers.length; i++) {
            var child = group.layers[i];
            if (child.typename === "LayerSet" && child.blendMode === BlendMode.PASSTHROUGH) {
                if (blendsAcrossLayers(child)) return true;
            } else if (child.blendMode !== BlendMode.NORMAL) return true;
        }
        return false;
    }
    function needsBake(group) {
        var meta = getLayerMetaById(group.id);
        if (meta.hasMask || meta.hasVectorMask || meta.hasEffects || meta.artboard ||
            meta.fillOpacity < 255 || group.opacity < 99.9 ||
            (group.blendMode !== BlendMode.PASSTHROUGH && group.blendMode !== BlendMode.NORMAL)) return true;
        if (group.blendMode === BlendMode.NORMAL && blendsAcrossLayers(group)) return true;
        for (var i = 0; i < group.layers.length; i++) {
            var l = group.layers[i];
            if (wasVisible(l) && isAdjustmentLayer(l) && !grouped(l)) return true;
        }
        return false;
    }
    function addUnit(layer, targets, ancestors, visible, kind, count, notes) {
        var blend = layer.blendMode;
        if (blend !== BlendMode.NORMAL && blend !== BlendMode.PASSTHROUGH) {
            notes.push("图层「" + layer.name + "」使用了非正常混合模式（" + enumName(blend) + "），导入 Studio 后按普通透明层叠加");
        }
        for (var i = 0; i < notes.length; i++) warnings.push(notes[i]);
        units.push({ name: layer.name, targets: targets, ancestors: ancestors, visible: visible,
            kind: kind, blendMode: enumName(blend), clippedCount: count, warnings: notes });
    }
    function addBase(layer, ancestors, visible) {
        if (layer.typename === "LayerSet") {
            if (job.groupMode !== "split" && needsBake(layer)) {
                addUnit(layer, [layer], ancestors, visible, "LAYER_GROUP", 0, []);
            } else {
                collect(layer, ancestors.concat([layer]), visible);
            }
        } else if (isAdjustmentLayer(layer)) {
            warnings.push("跳过独立调整层「" + layer.name + "」（无法脱离底层单独导出为打印图层）");
        } else {
            addUnit(layer, [layer], ancestors, visible, enumName(layer.kind), 0, []);
        }
    }
    function collect(container, ancestors, parentVisible) {
        var layers = container.layers;
        for (var i = layers.length - 1; i >= 0; i--) {
            var base = layers[i], clips = [], targets = [base], j, clip;
            var visible = parentVisible && wasVisible(base);
            if (grouped(base)) {
                warnings.push("跳过缺少基底的剪贴层「" + base.name + "」");
                continue;
            }
            for (; i > 0 && grouped(layers[i - 1]); i--) clips.push(layers[i - 1]);
            if (!visible && !job.includeHidden) continue;
            if (clips.length && job.groupMode !== "split") {
                for (j = 0; j < clips.length; j++) if (wasVisible(clips[j])) targets.push(clips[j]);
                addUnit(base, targets, ancestors, visible, "CLIPPING_GROUP", clips.length, []);
            } else {
                addBase(base, ancestors, visible);
                for (j = 0; j < clips.length; j++) {
                    clip = clips[j];
                    if (!(visible && wasVisible(clip)) && !job.includeHidden) continue;
                    addUnit(clip, [base, clip], ancestors, visible && wasVisible(clip), "CLIPPING_LAYER", 1,
                        ["拆分模式：「" + clip.name + "」PNG 包含剪贴基底；重复叠加可能与 Photoshop 不同"]);
                }
            }
        }
    }
    function px(v) { return v.as("px"); }
    function crop(doc, l, t, r, b) {
        doc.crop([UnitValue(l, "px"), UnitValue(t, "px"), UnitValue(r, "px"), UnitValue(b, "px")]);
    }
    function extendVisibleBounds(container, box) {
        for (var i = 0; i < container.layers.length; i++) {
            var layer = container.layers[i];
            if (!layer.visible) continue;
            var b = layer.bounds;
            box[0] = Math.min(box[0], Math.floor(px(b[0])));
            box[1] = Math.min(box[1], Math.floor(px(b[1])));
            box[2] = Math.max(box[2], Math.ceil(px(b[2])));
            box[3] = Math.max(box[3], Math.ceil(px(b[3])));
            if (layer.typename === "LayerSet") extendVisibleBounds(layer, box);
        }
    }
    function closeDuplicate() {
        dupDoc.close(SaveOptions.DONOTSAVECHANGES);
        dupDoc = null;
        app.activeDocument = workDoc;
    }
    function skipEmpty(unit) {
        warnings.push("跳过空图层「" + unit.name + "」（无可见像素）");
        return null;
    }
    function renderUnit(unit, index, name, w, h) {
        var i, b, l, t, r, bt, png, meta;
        var clip = job.clipToCanvas !== false;
        var box = [0, 0, w, h];
        var target = unit.targets[0];
        var needMerge = !clip || unit.targets.length > 1 || target.typename === "LayerSet" ||
            unit.kind === "CLIPPING_GROUP" || target.kind !== LayerKind.NORMAL;
        if (!needMerge) {
            meta = getLayerMetaById(target.id);
            needMerge = meta.hasEffects || meta.hasMask || meta.hasVectorMask ||
                meta.fillOpacity < 255 || target.opacity < 99.9;
        }
        // Merged-only duplication uses the original canvas as its render viewport.
        // For overflow mode keep the editable layers and enlarge (never cut) that viewport first.
        dupDoc = workDoc.duplicate("em_tmp_unit", clip);
        app.activeDocument = dupDoc;
        if (dupDoc.layers.length === 0) return skipEmpty(unit);
        if (!clip) {
            extendVisibleBounds(dupDoc, box);
            if (box[0] !== 0 || box[1] !== 0 || box[2] !== w || box[3] !== h) {
                crop(dupDoc, box[0], box[1], box[2], box[3]);
            }
        }
        if (needMerge) {
            // Bake styles before cropping: a new edge must not acquire an inner stroke.
            var dummy = dupDoc.artLayers.add();
            if (dupDoc.layers.length > 1) dummy.move(dupDoc, ElementPlacement.PLACEATEND);
            var hasContentLayer = false;
            for (i = 0; i < dupDoc.layers.length; i++) {
                if (dupDoc.layers[i].id !== dummy.id && dupDoc.layers[i].visible) {
                    hasContentLayer = true;
                    break;
                }
            }
            if (!hasContentLayer) return skipEmpty(unit);
            dupDoc.mergeVisibleLayers();
            if (clip) crop(dupDoc, 0, 0, w, h);
        }
        b = dupDoc.activeLayer.bounds;
        l = Math.floor(px(b[0])); t = Math.floor(px(b[1]));
        r = Math.ceil(px(b[2])); bt = Math.ceil(px(b[3]));
        if (clip) {
            l = Math.max(0, l); t = Math.max(0, t); r = Math.min(w, r); bt = Math.min(h, bt);
        }
        if (r <= l || bt <= t) return skipEmpty(unit);
        if (l !== 0 || t !== 0 || r !== box[2] - box[0] || bt !== box[3] - box[1]) crop(dupDoc, l, t, r, bt);
        png = new PNGSaveOptions();
        png.compression = 1;
        png.interlaced = false;
        dupDoc.saveAs(new File(job.outputDir + "/" + name), png, true, Extension.LOWERCASE);
        return { index: index, name: unit.name, left: l + box[0], top: t + box[1], width: r - l, height: bt - t,
            opacity: 1, visible: unit.visible, file: name, kind: unit.kind, blendMode: unit.blendMode,
            clippedCount: unit.clippedCount, warnings: unit.warnings };
    }
    function exportUnit(unit, index, w, h) {
        var name = "layer_" + ("00" + index).slice(-Math.max(3, String(index).length)) + ".png";
        var target = unit.targets[0];
        if (job.preRendered && unit.targets.length === 1 && target.typename === "ArtLayer" &&
            unit.kind !== "CLIPPING_GROUP" && unit.kind !== "CLIPPING_LAYER") {
            var pre = job.preRendered[String(target.id)];
            if (pre && pre.empty) return skipEmpty(unit);
            if (pre && pre.file === "fast_" + target.id + ".png") {
                var src = new File(job.outputDir + "/" + pre.file);
                var dest = new File(job.outputDir + "/" + name);
                if (src.exists && src.length > 0 && (!dest.exists || dest.remove()) && src.rename(name)) {
                    return { index: index, name: unit.name, left: pre.left, top: pre.top,
                        width: pre.width, height: pre.height, opacity: 1, visible: unit.visible,
                        file: name, kind: unit.kind, blendMode: unit.blendMode, clippedCount: 0,
                        warnings: unit.warnings, source: "node-fast" };
                }
            }
        }
        var shown = [], i;
        try {
            for (i = 0; i < unit.ancestors.length; i++) showLayer(unit.ancestors[i], shown, false);
            for (i = 0; i < unit.targets.length; i++) showLayer(unit.targets[i], shown, true);
            return renderUnit(unit, index, name, w, h);
        } finally {
            try { if (dupDoc) closeDuplicate(); }
            finally {
                for (var s = shown.length - 1; s >= 0; s--) shown[s].visible = false;
            }
        }
    }
    function colorProfile(doc) {
        try { return doc.colorProfileName; } catch (e) { return ""; }
    }
    function cleanupError(e) {
        var prefix = manifest && manifest.error ? manifest.error + "；" : "";
        manifest = { ok: false, error: prefix + "恢复 Photoshop 现场失败：" + message(e) };
    }

    try {
        app.displayDialogs = DialogModes.NO;
        app.preferences.rulerUnits = Units.PIXELS;
        job = readJob(new File(__EM_PSD_JOB_FILE__));
        workDoc = app.open(new File(job.inputFile));
        var origMode = enumName(workDoc.mode), origProfile = colorProfile(workDoc);
        // Opening under a different Photoshop working profile can change the
        // document. Do not mix its converted pixels with the original bytes.
        if (workDoc.mode !== DocumentMode.RGB || workDoc.bitsPerChannel !== BitsPerChannelType.EIGHT ||
            (origProfile && origProfile !== profile)) job.preRendered = null;
        var w = Math.round(px(workDoc.width)), h = Math.round(px(workDoc.height));
        var dpi = Math.round(workDoc.resolution * 100) / 100;
        if (workDoc.mode !== DocumentMode.RGB) {
            workDoc.changeMode(ChangeMode.RGB);
            warnings.push("已将 " + origMode + " 转为 RGB");
        }
        if (workDoc.bitsPerChannel !== BitsPerChannelType.EIGHT) {
            workDoc.bitsPerChannel = BitsPerChannelType.EIGHT;
            warnings.push("已将文档转为 8 位");
        }
        // Avoid needless round trips for documents already tagged sRGB.
        if (colorProfile(workDoc) !== profile) {
            try { workDoc.convertProfile(profile, Intent.RELATIVECOLORIMETRIC, true, false); }
            catch (e) { warnings.push("无法转换到 sRGB：" + message(e)); }
        }
        for (var i = 0; i < workDoc.layers.length; i++) {
            if (workDoc.layers[i].typename === "ArtLayer" && workDoc.layers[i].isBackgroundLayer) {
                workDoc.layers[i].isBackgroundLayer = false;
            }
        }
        snapshot(workDoc);
        collect(workDoc, [], true);
        // Hide descendants first, then parents, exactly once for the entire job.
        for (i = all.length - 1; i >= 0; i--) if (all[i].visible) all[i].visible = false;
        manifest = { ok: true, engine: "ps2026", width: w, height: h, dpi: dpi, colorMode: enumName(workDoc.mode),
            colorProfile: colorProfile(workDoc), originalColorMode: origMode, originalColorProfile: origProfile,
            layers: [], warnings: warnings };
        if (job.cacheKey) manifest.cacheKey = job.cacheKey;
        for (i = 0; i < units.length; i++) {
            var row = exportUnit(units[i], manifest.layers.length, w, h);
            if (row) manifest.layers.push(row);
        }
    } catch (e) {
        manifest = { ok: false, error: message(e) };
        if (!job) throw e;
    } finally {
        try { if (dupDoc) dupDoc.close(SaveOptions.DONOTSAVECHANGES); } catch (e) { cleanupError(e); }
        try { if (workDoc) workDoc.close(SaveOptions.DONOTSAVECHANGES); } catch (e) { cleanupError(e); }
        try {
            if (prevActiveDoc) {
                for (var n = 0; n < app.documents.length; n++) {
                    if (app.documents[n] === prevActiveDoc || app.documents[n].id === prevActiveDoc.id) {
                        app.activeDocument = prevActiveDoc;
                        break;
                    }
                }
            }
        } catch (e) { cleanupError(e); }
        try { app.preferences.rulerUnits = prevRulerUnits; } catch (e) { cleanupError(e); }
        try { app.displayDialogs = prevDialogs; } catch (e) { cleanupError(e); }
    }
    if (manifest.ok) {
        var actualActiveId = app.documents.length ? app.activeDocument.id : null;
        manifest.photoshopVersion = app.version;
        manifest.sessionRestored = app.documents.length === prevDocCount && actualActiveId === prevActiveId &&
            app.preferences.rulerUnits === prevRulerUnits && app.displayDialogs === prevDialogs;
        manifest.documentsBefore = prevDocCount;
        manifest.documentsAfter = app.documents.length;
        if (!manifest.sessionRestored) warnings.push("未能确认 Photoshop 会话完全恢复");
    }
    writeManifest(manifest);
})();
