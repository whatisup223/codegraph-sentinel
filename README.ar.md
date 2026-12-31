<div align="center" dir="rtl">
  <img src="assets/logo.svg" alt="CodeGraph Sentinel" width="72" height="72" />
  <h1>CodeGraph Sentinel</h1>
  <p>محرك فهرسة هيكلية محلي (Local-first)، وخادم أدوات MCP، ومتعقب أحداث دورة الحياة، ووحدة استعلامات SQL، وشات ذكاء اصطناعي مدمج، وعارض علاقات تفاعلي فوري لوكلاء البرمجة.</p>
  <p>
    <a href="README.md">English</a> |
    <a href="README.ar.md"><strong>العربية</strong></a> |
    <a href="docs/ARCHITECTURE.md">المعمارية</a> |
    <a href="docs/TOOLS.md">مرجع أدوات MCP</a> |
    <a href="docs/SETUP.md">دليل التكامل</a> |
    <a href="CHANGELOG.md">سجل التغييرات</a> |
    <a href="SECURITY.md">الأمان</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-b91c1c.svg" alt="PolyForm Noncommercial 1.0.0" />
    <img src="https://img.shields.io/badge/node-%3E%3D22-0f172a.svg" alt="Node.js 22+" />
    <img src="https://img.shields.io/badge/storage-node%3Asqlite%20%2B%20FTS5-0f172a.svg" alt="SQLite FTS5" />
    <img src="https://img.shields.io/badge/transport-MCP%20stdio%20%7C%20HTTP%2FSSE-0f172a.svg" alt="MCP stdio and HTTP/SSE" />
    <a href="https://paypal.me/MohamedE235?locale.x=en_US&country.x=EG"><img src="https://img.shields.io/badge/PayPal-Support-00457C?logo=paypal&logoColor=white" alt="PayPal Support" /></a>
  </p>
</div>

<div dir="rtl">

---

## نظرة عامة

تقوم **CodeGraph Sentinel** بفهرسة المستودع البرمجي داخل قاعدة بيانات **SQLite + FTS5** محلية في المسار `.codegraph/graph.sqlite` وتوفير استعلامات هيكلية حتمية عبر بروتوكول **MCP (Model Context Protocol)**. تهدف الأداة إلى استبدال البحث النصي الأعمى (`grep`) برسم بياني محسوب مسبقاً للرموز، وعلاقات الاستدعاء (`callers`/`callees`)، وإغلاق الاعتماديات الانتقالي (`transitive imports`)، وربط عقود الـ API وقواعد البيانات، وكشف التكرار الهيكلي، وتاريخ الإصلاحات في Git، وبوابة تحقق صياغة محدودة النطاق.

يعمل النظام بالكامل محلياً بدون أي اتصال خارجي إلزامي وبدون تجميع إضافات C++ أصلية.

## جولة مرئية داخل الأداة

| النظرة المعمارية (`Architecture`) | شبكة الكود الكاملة (`All Code`) |
|---|---|
| ![Architecture Map](assets/architecture-map.png) | ![All Code Graph](assets/all-code-graph.png) |

| رصد تغييرات Git ونطاق التأثير | فاحص الخصائص والأوامر المباشرة |
|---|---|
| ![Git Changes Impact](assets/git-changes-impact.png) | ![Inspector Properties](assets/inspector-properties.png) |

| تبويب العلاقات (`Callers` / `Impact Radius`) | شات AI المدمج مع التنسيق وSkeleton |
|---|---|
| ![Inspector Relations](assets/inspector-relations.png) | ![AI Chat Explain](assets/ai-chat-explain.png) |

| وحدة استعلامات SQL للقراءة فقط | مستكشف الرموز (`Explorer`) |
|---|---|
| ![Query Console](assets/query-console.png) | ![Symbol Explorer](assets/symbol-explorer.png) |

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

تتوفر الحزم الجاهزة للتحميل (`.zip` و`.vsix` و`.tar.gz`) في صفحة **[GitHub Releases](https://github.com/whatisup223/codegraph-sentinel/releases)**. وللبناء من المصدر:

```bash
git clone https://github.com/whatisup223/codegraph-sentinel.git
cd codegraph-sentinel
npm install
npm run typecheck
npm run build
npm run bundle
npm test
```

## التكامل مع المحررات والوكلاء

تسجيل خادم MCP تلقائياً في العملاء المكتشفين بأمر واحد (مع أخذ نسخة احتياطية `.cg-backup` قبل أي تعديل):

```bash
npm run setup
```

لإنشاء ملفات الإعداد للعملاء غير المثبّتين أيضاً: `node scripts/setup-clients.mjs --all`.

| العميل | مسار الإعداد | الصيغة / المفتاح |
|---|---|---|
| **Google Antigravity** | `agy plugin install ./dist-plugin` | إضافة أصلية + امتداد `.vsix` |
| **OpenAI Codex** | `~/.codex/config.toml` | TOML `[mcp_servers.codegraph]` |
| **Kilo Code** | `~/.config/kilo/kilo.jsonc` | `mcp.codegraph` |
| **OpenCode** | `~/.config/opencode/opencode.json` | `mcp.codegraph` |
| **Claude Code** | `~/.claude.json` | `mcpServers.codegraph` |
| **Gemini CLI** | `~/.gemini/settings.json` | `mcpServers.codegraph` |
| **Cursor** | `~/.cursor/mcp.json` | `mcpServers.codegraph` + `.vsix` |
| **Windsurf** | `~/.codeium/windsurf/mcp_config.json` | `mcpServers.codegraph` + `.vsix` |
| **VS Code** | `User/mcp.json` | `servers.codegraph` + `.vsix` |
| **Zed** | `Zed/settings.json` | `context_servers.codegraph` |
| **Cline / Roo Code** | `cline_mcp_settings.json` | `mcpServers.codegraph` |

لتفاصيل التكامل اليدوي ومرجع HTTP API راجع [docs/SETUP.md](docs/SETUP.md).

## واجهة أدوات MCP

المرجع الكامل: [docs/TOOLS.md](docs/TOOLS.md).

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

## الترخيص والاستخدام التجاري

مرخّص بموجب **PolyForm Noncommercial License 1.0.0** ([LICENSE](LICENSE)).

- **مجاني** للاستخدام الشخصي، والتعلّم، والأبحاث الأكاديمية، والمشاريع غير الربحية.
- **يُمنع الاستخدام التجاري** بدون الحصول على ترخيص تجاري منفصل من المؤلف.

## الدعم والمطور

- **المطور:** Muhammed al dessouki
- **GitHub:** https://github.com/whatisup223
- **WhatsApp (للتراخيص التجارية والاستفسارات):** <span dir="ltr">+201022035190</span>
- **الدعم المادي:** [PayPal](https://paypal.me/MohamedE235?locale.x=en_US&country.x=EG)

</div>
