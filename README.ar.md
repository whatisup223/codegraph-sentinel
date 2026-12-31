<div align="center" dir="rtl">
  <img src="assets/logo.svg" alt="شعار CodeGraph Sentinel" width="84" height="84" />
  <h1>CodeGraph Sentinel</h1>
  <p><strong>خريطة معرفة محلية للكود، حارس ضد التكرار والانتكاسات (Regressions)، مقطّع سياق لتوفير التوكنز، وحدة استعلامات SQL، شات ذكاء اصطناعي مدمج، وخريطة تفاعلية حية لوكلاء البرمجة.</strong></p>

  <p>
    <a href="README.md">English</a> ·
    <a href="README.ar.md"><strong>العربية</strong></a> ·
    <a href="docs/SETUP.md">دليل التثبيت</a> ·
    <a href="docs/ARCHITECTURE.md">المعمارية</a> ·
    <a href="docs/TOOLS.md">أدوات MCP</a> ·
    <a href="CONTRIBUTING.md">المساهمة</a>
  </p>

  <p>
    <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="ترخيص MIT" />
    <img src="https://img.shields.io/badge/node-%3E%3D22-green.svg" alt="Node.js 22+" />
    <img src="https://img.shields.io/badge/MCP-ready-38bdf8.svg" alt="جاهز لـ MCP" />
    <img src="https://img.shields.io/badge/UI%20languages-14-f59e0b.svg" alt="14 لغة واجهة" />
  </p>
</div>

<div dir="rtl">

---

## لماذا CodeGraph Sentinel؟

تفقد وكلاء البرمجة جزءاً كبيراً من الدقة عندما تعتمد على البحث النصي العشوائي (`grep`) داخل المشاريع الكبيرة — فينسى الوكيل بعض المستدعين، أو يكرر دالة موجودة بالفعل، أو يلغي إصلاحاً قديماً. **CodeGraph Sentinel** تبني فهرساً هيكلياً دائماً محلياً داخل **SQLite + FTS5** بدون أي خوادم خارجية، وبدون تسريب الكود، وبدون تجميع إضافات C++ على Windows أو macOS أو Linux.

### أبرز المزايا

- **محللات AST وتوكنز حقيقية**
  - **PHP 8** — محلل دفعي أصلي عبر `token_get_all()` من محرك Zend مع دعم `namespace` و`use` (PSR-4)، وإغلاق انتقالي لـ `require_once`، وتتبع نوع المتغيرات والخصائص (`$var = new Class()` و`$this->prop = new Class()`)، وحساب دقيق لنهاية الدوال (`T_CURLY_OPEN`)، وربط استدعاءات `fetch` و`$.ajax` و`<form action>` وHTMX (`hx-*`) بملفات API، وتحليل `<script>` المضمنة داخل `.php` عبر Acorn.
  - **JavaScript / Node.js** — محلل `acorn` AST كامل.
  - **TypeScript** — عبر `stripTypeScriptTypes()` المدمج في Node.js + `acorn` AST + استخراج `interface` و`type` و`enum`.
  - **Python** — محلل دفعي عبر وحدة `ast` المدمجة مع استخراج الكلاسات والدوال والـ decorators (`@app.get/...`) وربط الاستدعاءات الموثّقة بالنوع.
  - **14 لغة وتنسيقاً إضافياً** — محلل هيكلي لـ Go وRust وJava وKotlin وC# وC وC++ وRuby وSwift وDart وSQL وGraphQL وPrisma وShell.
- **تمييز `READ` / `WRITE` لجداول قاعدة البيانات ورصد الاستدعاءات الديناميكية**
  - تصنيف استعلامات SQL والـ ORM إلى `READ:SELECT` و`WRITE:INSERT / UPDATE / DELETE` لكل جدول.
  - رصد الاستدعاءات الديناميكية (`call_user_func`, `$fn()`, `eval`, `window[action]()`, `getattr`) وتنبيه الوكيل بها بدلاً من تجاهلها بصمت.
- **توفير التوكنز (Progressive Disclosure)**
  - بطاقات سياق مضغوطة (`cg_prepare_task`) وقراءة أسطر الدالة فقط (`cg_get_slice`) بدلاً من تحميل الملفات كاملة.
- **خريطة حية تفاعلية (إضافة داخل المحرر + مشاهد مستقل)**
  - أوضاع **المعمارية (`Architecture`)** و**البؤرة (`Focus`)** و**كل الكود (`All Code`)** مع تخطيط طبقي منظم و`Fit` تلقائي.
  - **مسار نشاط حي (`A → B → C`)** في وضع Focus + شريط زمني **Timeline** قابل للنقر + كاميرا **Auto-Follow** ناعمة مع زر `Follow`.
  - **فاحص بـ 3 تابات:** `Properties` (أوامر `Trace`، `Impact`، `E2E Flow`، `Similar`، `Git Fixes`، `Code Slice`، `Verify` + قوالب SQL)، و`Relations` (مع قوائم `READ`/`WRITE` للجداول و`dynamic_refs`)، و`AI Chat` (تنسيق Markdown مع RTL/LTR تلقائي، Skeleton متحرك، دعم موديل المحرر أو مزودين خارجيين/مخصصين مع جلب الموديلات تلقائياً `/models` وCache في SQLite).
- **14 لغة واجهة بأعلام SVG حقيقية**
  - الإنجليزية (الافتراضية)، العربية (علم مصر SVG مع RTL كامل)، الفرنسية، الإسبانية، الألمانية، الإيطالية، التركية، الروسية، البرتغالية، الهندية، الإندونيسية، الصينية، اليابانية، والكورية.
- **تعمل مع كل الوكلاء والمحررات**
  - **Google Antigravity** (App / IDE / CLI)، **Kilo Code**، **OpenCode**، **Claude Code**، **Cursor**، و**Windsurf**.

---

## البدء السريع

### المتطلبات

- **Node.js 22+** (لاستخدام `node:sqlite` + `FTS5` المدمجين)
- اختياري لأعلى دقة AST:
  - **PHP 8+** CLI (`php`) لتحليل PHP الأصلي وفحص `php -l`
  - **Python 3.10+** CLI (`python`) لتحليل Python `ast` وفحص `py_compile`

### التثبيت والبناء والاختبار

```bash
git clone https://github.com/whatisup223/codegraph-sentinel.git
cd codegraph-sentinel
npm install
npm run typecheck
npm run build
npm run bundle
npm test
```

### ربط كل المحررات بأمر واحد

يقوم السكربت بتسجيل خادم الـ MCP في المحررات المكتشفة تلقائياً مع حفظ نسخة احتياطية `.cg-backup` لكل ملف:

```bash
npm run setup
```

لتثبيت الإضافة داخل **Google Antigravity**:

```bash
agy plugin validate --strict ./dist-plugin
agy plugin install ./dist-plugin
```

للتفاصيل الكاملة لكل محرر راجع **[docs/SETUP.md](docs/SETUP.md)**.

### تشغيل المشاهد المستقل

```bash
node dist-plugin/dist/cli.js /path/to/your/project
```

على Windows يمكنك أيضاً سحب مجلد أي مشروع فوق ملف `open-live-map.bat`.

---

## أدوات MCP المتاحة (12)

المرجع الكامل بالمعاملات والأمثلة: **[docs/TOOLS.md](docs/TOOLS.md)**.

| الأداة | الوظيفة |
|---|---|
| `cg_index` | فهرسة أو تحديث المشروع تزايدياً |
| `cg_prepare_task` | بناء بطاقة سياق مضغوطة قبل التعديل |
| `cg_trace_symbol` | تتبّع توقيع الدالة والمستدعين وما تستدعيه |
| `cg_impact_radius` | حساب نطاق التأثير حسب العمق ودرجة الثقة |
| `cg_find_similar` | كشف الدوال والحلول المشابهة بنيوياً لمنع التكرار |
| `cg_recent_fixes` | فحص سجل Git للإصلاحات السابقة لنفس المنطقة |
| `cg_get_slice` | قراءة أسطر الدالة فقط لتوفير التوكنز |
| `cg_checklist` | تتبّع العناصر قيد التعديل والمتأثرة والمؤكدة |
| `cg_detect_changes` | ربط `git status` بالرسم البياني + فحص صيغة سريع للملفات المعدّلة |
| `cg_health` | كشف التبعيات الدائرية، الكود غير المستدعى، والملفات عالية الاقتران |
| `cg_live_map` | فتح الخريطة التفاعلية الحية |
| `cg_live_delta` | *(للواجهة فقط — صفر توكنز)* بث التحديثات الحية للخريطة |

---

## نطاق الأداة وحدودها بصراحة

لا توجد أداة تحليل ساكن تستطيع ضمان دقة 100% حرفياً في اللغات الديناميكية (`PHP`, `JavaScript`, `Python`). لذلك يتم رصد الاستدعاءات الديناميكية وقت التشغيل (`$fn()`, `call_user_func`, `window[action]`, وSQL المجمّع ديناميكياً) وإبرازها بوضوح في جدول `dynamic_refs` بدلاً من تجاهلها بصمت.

---

## المطور والحقوق

- **المطور:** Muhammed al dessouki
- **GitHub:** [github.com/whatisup223](https://github.com/whatisup223)
- **WhatsApp:** <span dir="ltr">+201022035190</span> (`https://wa.me/201022035190`)
- **المصدر:** صُنع بكل حب في مصر

## الترخيص

MIT — راجع ملف [LICENSE](LICENSE).

</div>
