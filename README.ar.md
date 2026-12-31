<div align="center" dir="rtl">
  <img src="assets/logo.svg" alt="CodeGraph Sentinel" width="72" height="72" />
  <h1>CodeGraph Sentinel</h1>
  <p>محرك فهرسة هيكلية محلي (Local-first)، وخادم أدوات MCP، ومتعقب أحداث دورة الحياة، ووحدة استعلامات SQL، وعارض علاقات تفاعلي فوري لوكلاء البرمجة.</p>
  <p>
    <a href="README.md">English</a> |
    <a href="README.ar.md"><strong>العربية</strong></a> |
    <a href="docs/ARCHITECTURE.md">المعمارية</a> |
    <a href="docs/TOOLS.md">مرجع أدوات MCP</a> |
    <a href="docs/SETUP.md">دليل التكامل</a> |
    <a href="CONTRIBUTING.md">المساهمة</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/license-MIT-0f172a.svg" alt="MIT" />
    <img src="https://img.shields.io/badge/node-%3E%3D22-0f172a.svg" alt="Node.js 22+" />
    <img src="https://img.shields.io/badge/storage-node%3Asqlite%20%2B%20FTS5-0f172a.svg" alt="SQLite FTS5" />
    <img src="https://img.shields.io/badge/transport-MCP%20stdio%20%7C%20HTTP%2FSSE-0f172a.svg" alt="MCP stdio and HTTP/SSE" />
  </p>
</div>

<div dir="rtl">

---

## نظرة عامة

تقوم **CodeGraph Sentinel** بفهرسة المستودع البرمجي داخل قاعدة بيانات **SQLite + FTS5** محلية في المسار `.codegraph/graph.sqlite` وتوفير استعلامات هيكلية حتمية عبر بروتوكول **MCP (Model Context Protocol)**. تهدف الأداة إلى استبدال البحث النصي الأعمى (`grep`) برسم بياني محسوب مسبقاً للرموز، وعلاقات الاستدعاء (`callers`/`callees`)، وإغلاق الاعتماديات الانتقالي (`transitive imports`)، وربط عقود الـ API وقواعد البيانات، وكشف التكرار الهيكلي، وتاريخ الإصلاحات في Git، وبوابة تحقق صياغة محدودة النطاق.

يعمل النظام بالكامل محلياً بدون أي اتصال خارجي إلزامي وبدون تجميع إضافات C++ أصلية.

## القدرات الهندسية

| المكوّن الفرعي | آلية التنفيذ | المخرجات |
|---|---|---|
| **محلل PHP 8** | تحليل دفعي عبر `token_get_all()` في `scripts/php-tokenize.php` + `src/indexer/php-ast.ts` | الكلاسات، Interfaces، Traits، Enums، الدوال، الـ Methods، حل `namespace`/`use` (PSR-4)، مسارات `require_once`، استنتاج نوع المتغيرات والخصائص محلياً (`$var = new T()`، `$this->prop = new T()`)، تتبّع `T_CURLY_OPEN` لحساب `end_line` بدقة، روابط HTMX (`hx-*`) وAJAX و`fetch` و`<form action>`، وتمرير `<script>` المضمنة إلى Acorn |
| **محلل JavaScript** | شجرة نحوية عبر `acorn` (`src/indexer/js-ast.ts`) | استيرادات ESM/CommonJS، الكلاسات، الدوال، تعبيرات Arrow، مسارات Express/Fastify، استدعاءات `fetch`/`axios`، وتتبع `new T()` |
| **محلل TypeScript** | `stripTypeScriptTypes()` في Node + `acorn` + استخراج تعريفات TS (`src/indexer/ts-ast.ts`) | تحليل `.ts`/`.mts`/`.cts` مع استخراج `interface` و`type` و`enum` (يرجع `.tsx`/`.jsx` إلى المحلل الهيكلي) |
| **محلل Python** | تحليل دفعي عبر `ast.parse()` في `scripts/py-tokenize.py` + `src/indexer/py-ast.ts` | الكلاسات، الوراثة، الدوال، مسارات FastAPI/Flask (`decorators`)، واستنتاج الأنواع من المعاملات والتعيينات |
| **اللغات الإضافية** | محلل هيكلي (`src/indexer/parser.ts`) | Go، Rust، Java، Kotlin، C#، C، C++، Ruby، Swift، Dart، SQL، GraphQL، Prisma، Shell |
| **محرك حل العلاقات** | `CodeGraphDB.resolveEdges()` (`src/indexer/graph-db.ts`) | عزل لغوي صارم على مستوى الرمز المصدر، مطابقة المالك الدقيق (`targetOwner`)، إغلاق انتقالي بعمق خطوتين لملفات الاستيراد، خفض أولوية ملفات الضوضاء (`install*.php`, `setup.php`, `migrate.php`, `seed.php`, `licensing/login.php`)، تطبيع مسارات API النسبية، وتصنيف SQL إلى `READ:SELECT` / `WRITE:*` |
| **رصد النقاط العمياء وقت التشغيل** | جدول `dynamic_refs` | تسجيل `call_user_func`، `$fn()`، `eval`، `window[action]()`، و`getattr` الديناميكي لتنبيه المستهلك بحدود التحليل الساكن |
| **كشف التكرار** | بصمة SHA-256 للهيكل الموحّد (`structural_hash`) + `FTS5` | اكتشاف الدوال المتطابقة هيكلياً بين الملفات بغض النظر عن أسماء المتغيرات |
| **بوابة التحقق السريع** | `src/indexer/syntax-gate.ts` | فحوص صيغة للقراءة فقط على الملفات المعدّلة في Git فقط (`php -l`, `node --check`, `py_compile`) |
| **تقرير صحة المعمارية** | `CodeGraphDB.getArchitectureHealth()` | كشف دورات الاستيراد عبر DFS، الرموز غير المستدعاة (مع استثناء `*.min.js` و`*.bundle.js`)، الملفات عالية الاقتران، وإحصاء الاستدعاءات الديناميكية |
| **واجهة المتابعة الحية** | خادم HTTP/SSE (`src/viewer/live-server.ts`) + Canvas 2D (`ui/live-map.html`) | تخطيط معماري طبقي، وضع `Focus` بمسار نشاط مرقّم وكاميرا متابعة تلقائية، وحدة استعلامات SQL للقراءة فقط، فاحص بـ 3 أقسام (`Properties`, `Relations`, `AI Chat`)، ودعم Webview داخل المحرر |
| **تعدد لغات الواجهة** | قاموس مدمج (`ui/live-map.html`) | 14 لغة واجهة مع تبديل تلقائي للاتجاه LTR/RTL (الافتراضية: `en`) |

## المتطلبات

- **Node.js `>= 22`** (لاستخدام `node:sqlite` مع `FTS5` و`stripTypeScriptTypes` المدمجين)
- أدوات اختيارية لتفعيل التحليل الأصلي وبوابة الصيغة:
  - **PHP `>= 8.0`** على `PATH`
  - **Python `>= 3.10`** على `PATH`
  - **Git** على `PATH` (مطلوب لأداتي `cg_recent_fixes` و`cg_detect_changes`)

## التثبيت والبناء

```bash
git clone https://github.com/whatisup223/codegraph-sentinel.git
cd codegraph-sentinel
npm install
npm run typecheck
npm run build
npm run bundle
npm test
```

مخرجات البناء:
- `dist/` — مخرجات TypeScript المترجمة للتشغيل المحلي وإضافة `vscode-extension/`
- `dist-plugin/` — حزمة إضافة مستقلة (ملف خادم ESM واحد، مشاهد CLI، منفّذ الـ Hooks، محللات PHP/Python، المهارة، الواجهة، والـ Manifest؛ بدون الحاجة إلى `node_modules` وقت التشغيل)

## التكامل مع المحررات والوكلاء

### التسجيل التلقائي عبر MCP

يقوم السكربت بتسجيل `dist-plugin/dist/server.js` في إعدادات العملاء المكتشفين بعد أخذ نسخة احتياطية `.cg-backup`:

```bash
npm run setup
```

لإنشاء مجلدات الإعداد للعملاء غير المثبّتين أيضاً:

```bash
node scripts/setup-clients.mjs --all
```

| العميل | مسار الإعداد | المفتاح |
|---|---|---|
| Kilo Code | `~/.config/kilo/kilo.jsonc` | `mcp.codegraph` |
| OpenCode | `~/.config/opencode/opencode.json` | `mcp.codegraph` |
| Claude Code | `~/.claude.json` | `mcpServers.codegraph` |
| Cursor | `~/.cursor/mcp.json` | `mcpServers.codegraph` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `mcpServers.codegraph` |

### إضافة Google Antigravity

```bash
agy plugin validate --strict ./dist-plugin
agy plugin install ./dist-plugin
```

لتفاصيل التكامل اليدوي وإضافة الشريط الجانبي داخل المحرر راجع [docs/SETUP.md](docs/SETUP.md).

### تشغيل العارض المستقل

```bash
node dist-plugin/dist/cli.js /path/to/repository [--port 4177] [--no-open]
```

يعمل على `http://127.0.0.1:4177` ويبث تغييرات الملفات (`fs.watch`) وتحديثات SQLite WAL عبر SSE (`/api/events`).

## الأوامر المتاحة

| الأمر | التنفيذ | الوظيفة |
|---|---|---|
| `npm run typecheck` | `tsc --noEmit` | فحص صارم للأنواع |
| `npm run build` | `tsc` | ترجمة `src/` إلى `dist/` |
| `npm run bundle` | `node scripts/bundle-plugin.mjs` | بناء الحزمة المستقلة `dist-plugin/` |
| `npm test` | `node tests/run-tests.mjs` | تشغيل اختبارات التكامل (PHP، JS داخل PHP، TS، Python، تصنيف SQL، كشف الدورات، بوابة الصيغة) |
| `npm run setup` | `node scripts/setup-clients.mjs` | تسجيل خادم MCP في العملاء المدعومين |

## واجهة أدوات MCP

راجع [docs/TOOLS.md](docs/TOOLS.md) لتفاصيل المعاملات وبنية الاستجابة.

| الأداة | الدور |
|---|---|
| `cg_index` | فهرسة تزايدية أو كاملة للمستودع |
| `cg_prepare_task` | بطاقة سياق مضغوطة لتقليل استهلاك السياق |
| `cg_trace_symbol` | التوقيع، نطاق الأسطر، المستدعون، وما يُستدعى |
| `cg_impact_radius` | حساب نطاق التأثير الصاعد بالعرض (`BFS`) مع درجة الثقة (`exact` / `inferred`) |
| `cg_find_similar` | البحث بالبصمة الهيكلية وتقاطع الكلمات المفتاحية لمنع التكرار |
| `cg_recent_fixes` | فحص سجل Git (`git log -S`) للإصلاحات السابقة |
| `cg_get_slice` | قراءة شريحة أسطر محددة للرمز فقط |
| `cg_checklist` | تتبّع حالة الرموز في الجلسة (`editing`, `inspecting`, `impacted`, `duplicate`, `verified`) |
| `cg_detect_changes` | ربط `git status --porcelain` بالرموز المتأثرة مع فحص الصيغة |
| `cg_health` | كشف الدورات، الرموز غير المستدعاة، الملفات المحورية، والمراجع الديناميكية |
| `cg_live_map` | فتح العارض الحي وإرجاع لقطة أولية للرسم البياني |
| `cg_live_delta` | أداة مخصصة للواجهة فقط (`visibility: ["app"]`) لتحديث الرسم بصفر توكنز |

## حدود الدقة

لا يستطيع التحليل الساكن رصد القيم التي تُبنى حصراً وقت التشغيل. يتم تسجيل الاستدعاءات الديناميكية (`$fn()`، `call_user_func`، `window[action]()`، ونصوص SQL المركّبة) داخل `dynamic_refs` وعرضها في الفاحص بدلاً من تجاهلها بصمت. في `src/indexer/parser.ts`، تعتمد اللغات التي لا تمتلك محلل AST مستقل حالياً (Go، Rust، Java، Kotlin، C#، C/C++، Ruby، Swift، Dart، و`.tsx`/`.jsx`) على تحليل هيكلي لا يحل أنواع المستقبلات المحلية بعد.

## المطور والترخيص

- **المطور:** Muhammed al dessouki
- **GitHub:** https://github.com/whatisup223
- **WhatsApp:** <span dir="ltr">+201022035190</span>
- **الترخيص:** MIT — راجع ملف [LICENSE](LICENSE)

</div>
