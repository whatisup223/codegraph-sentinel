<?php
// CodeGraph Sentinel — Batch PHP Tokenizer (uses native Zend Engine token_get_all)
// Reads a JSON array of absolute file paths from STDIN, outputs a JSON map of path => extracted facts.
error_reporting(0);

$rawInput = stream_get_contents(STDIN);
$files = json_decode($rawInput, true);
if (!is_array($files)) {
    echo json_encode([]);
    exit(0);
}

$stopCalls = array_flip([
    'echo','print','isset','empty','unset','die','exit','array','list','eval','compact',
    'extract','define','defined','count','strlen','substr','strpos','strrpos','strtolower',
    'strtoupper','trim','ltrim','rtrim','str_replace','str_ireplace','preg_match','preg_match_all',
    'preg_replace','preg_split','explode','implode','join','split','in_array','array_key_exists',
    'array_keys','array_values','array_merge','array_map','array_filter','array_push','array_pop',
    'array_shift','array_unshift','array_slice','array_unique','sort','rsort','ksort','asort',
    'is_array','is_string','is_numeric','is_int','is_float','is_bool','is_null','is_object',
    'is_file','is_dir','file_exists','file_get_contents','file_put_contents','mkdir','unlink',
    'intval','floatval','strval','boolval','round','floor','ceil','abs','min','max','rand',
    'mt_rand','date','time','strtotime','mktime','gmdate','json_encode','json_decode',
    'htmlspecialchars','htmlentities','strip_tags','urlencode','urldecode','base64_encode',
    'base64_decode','md5','sha1','hash','hash_hmac','password_hash','password_verify',
    'header','http_response_code','session_start','session_destroy','setcookie','getenv',
    'error_log','var_dump','print_r','ob_start','ob_get_clean','ob_end_clean','sprintf',
    'vsprintf','printf','number_format','class_exists','method_exists','function_exists',
    'property_exists','get_class','instanceof','dirname','basename','realpath','pathinfo',
    'mb_strlen','mb_substr','mb_strtolower','mb_strtoupper','curl_init','curl_setopt',
    'curl_exec','curl_close','curl_error','curl_getinfo','exception','stdclass',
]);

$pdoSkipMethods = array_flip([
    'prepare','execute','fetch','fetchall','fetchcolumn','fetchobject','rowcount',
    'lastinsertid','begintransaction','commit','rollback','bindvalue','bindparam','query',
    'exec','closecursor','errorinfo','errorcode','setattribute','quote','getmessage',
    'getcode','gettrace','gettraceasstring','getfile','getline',
]);

$results = [];

function nextSigToken($tokens, $start, $count) {
    for ($j = $start; $j < $count; $j++) {
        $tk = $tokens[$j];
        if (is_array($tk) && in_array($tk[0], [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT], true)) {
            continue;
        }
        return [$j, $tk];
    }
    return [-1, null];
}

function prevSigToken($tokens, $start) {
    for ($j = $start; $j >= 0; $j--) {
        $tk = $tokens[$j];
        if (is_array($tk) && in_array($tk[0], [T_WHITESPACE, T_COMMENT, T_DOC_COMMENT], true)) {
            continue;
        }
        return [$j, $tk];
    }
    return [-1, null];
}

function findBlockEndLine($tokens, $startIdx, $count, $fallbackLine) {
    $depth = 0;
    $seen = false;
    $lastLine = $fallbackLine;
    for ($j = $startIdx; $j < $count; $j++) {
        $tk = $tokens[$j];
        if (is_array($tk)) {
            $lastLine = $tk[2];
        }
        if ($tk === '{') {
            $depth++;
            $seen = true;
        } elseif ($tk === '}') {
            $depth--;
            if ($seen && $depth <= 0) {
                return $lastLine;
            }
        } elseif (!$seen && $tk === ';') {
            return $lastLine;
        }
    }
    return $lastLine;
}

foreach ($files as $filePath) {
    if (!is_file($filePath) || !is_readable($filePath)) {
        continue;
    }
    $source = file_get_contents($filePath);
    if ($source === false) {
        continue;
    }

    $tokens = @token_get_all($source);
    $count = count($tokens);
    $lines = preg_split('/\r?\n/', $source);
    $totalLines = count($lines);
    $baseName = basename($filePath);

    $symbols = [];
    $imports = [];
    $relations = [];
    $dbQueries = [];
    $apiCalls = [];

    $braceDepth = 0;
    $classStack = [];    // [['name' => ..., 'depth' => ..., 'symIdx' => ...]]
    $funcStack = [];     // [['name' => ..., 'depth' => ..., 'types' => [...], 'symIdx' => ...]]
    $topTypes = [];      // local var => ClassName at top-level
    $seenRel = [];

    $currentScopeName = function() use (&$funcStack, &$classStack, $baseName) {
        if (!empty($funcStack)) {
            return $funcStack[count($funcStack) - 1]['name'];
        }
        return $baseName;
    };

    $currentClassName = function() use (&$classStack) {
        if (!empty($classStack)) {
            return $classStack[count($classStack) - 1]['name'];
        }
        return null;
    };

    $lookupVarType = function($varName) use (&$funcStack, &$topTypes) {
        if (!empty($funcStack)) {
            $t = $funcStack[count($funcStack) - 1]['types'];
            if (isset($t[$varName])) return $t[$varName];
        }
        return $topTypes[$varName] ?? null;
    };

    $setVarType = function($varName, $className) use (&$funcStack, &$topTypes) {
        if (!empty($funcStack)) {
            $funcStack[count($funcStack) - 1]['types'][$varName] = $className;
        } else {
            $topTypes[$varName] = $className;
        }
    };

    $addRelation = function($src, $tgt, $kind, $line, $conf, $owner = null) use (&$relations, &$seenRel) {
        $key = $src . '|' . $tgt . '|' . $kind . '|' . ($owner ?? '');
        if (isset($seenRel[$key])) return;
        $seenRel[$key] = true;
        $relations[] = [
            'sourceName' => $src,
            'targetName' => $tgt,
            'kind' => $kind,
            'line' => $line,
            'confidence' => $conf,
            'targetOwner' => $owner,
        ];
    };

    $sqlRegex = '/\b(?:FROM|JOIN|INTO|UPDATE)\s+[`"\']?([A-Za-z_][A-Za-z0-9_]*)[`"\']?/i';
    $sqlSkip = array_flip([
        'select','where','values','set','from','null','true','false','dual','table','only',
        'as','on','and','or','not','inner','left','right','outer','cross','group','order',
        'having','limit','offset','union','case','when','then','else','end','this','self',
        'stdclass','exception','exists','distinct','ignore','low_priority','delayed',
    ]);

    for ($i = 0; $i < $count; $i++) {
        $tok = $tokens[$i];

        if ($tok === '{') {
            $braceDepth++;
            continue;
        }
        if (is_array($tok) && ($tok[0] === T_CURLY_OPEN || $tok[0] === T_DOLLAR_OPEN_CURLY_BRACES)) {
            $braceDepth++;
            continue;
        }
        if ($tok === '}') {
            $braceDepth = max(0, $braceDepth - 1);
            $curLine = 1;
            for ($back = $i - 1; $back >= max(0, $i - 6); $back--) {
                if (is_array($tokens[$back])) { $curLine = $tokens[$back][2]; break; }
            }
            while (!empty($funcStack) && $braceDepth < $funcStack[count($funcStack) - 1]['depth']) {
                $popped = array_pop($funcStack);
                if (isset($popped['symIdx']) && isset($symbols[$popped['symIdx']])) {
                    $symbols[$popped['symIdx']]['endLine'] = max($symbols[$popped['symIdx']]['line'], $curLine);
                }
            }
            while (!empty($classStack) && $braceDepth < $classStack[count($classStack) - 1]['depth']) {
                $popped = array_pop($classStack);
                if (isset($popped['symIdx']) && isset($symbols[$popped['symIdx']])) {
                    $symbols[$popped['symIdx']]['endLine'] = max($symbols[$popped['symIdx']]['line'], $curLine);
                }
            }
            continue;
        }

        if (!is_array($tok)) {
            continue;
        }

        $id = $tok[0];
        $text = $tok[1];
        $line = $tok[2];

        // 1. Class / Interface / Trait / Enum declarations
        if ($id === T_CLASS || $id === T_INTERFACE || $id === T_TRAIT || (defined('T_ENUM') && $id === T_ENUM)) {
            [$pi, $pt] = prevSigToken($tokens, $i - 1);
            if (is_array($pt) && $pt[0] === T_DOUBLE_COLON) continue; // Foo::class
            if (is_array($pt) && $pt[0] === T_NEW) continue;          // new class {}

            [$ni, $nt] = nextSigToken($tokens, $i + 1, $count);
            if (is_array($nt) && $nt[0] === T_STRING) {
                $name = $nt[1];
                $kind = $id === T_INTERFACE ? 'interface' : ($id === T_TRAIT ? 'trait' : ((defined('T_ENUM') && $id === T_ENUM) ? 'enum' : 'class'));
                $sig = trim(substr($lines[$line - 1] ?? '', 0, 180));
                $symIdx = count($symbols);
                $symbols[] = [
                    'name' => $name,
                    'kind' => $kind,
                    'line' => $line,
                    'endLine' => $totalLines,
                    'signature' => $sig,
                    'exported' => true,
                    'parentName' => null,
                ];
                $classStack[] = ['name' => $name, 'depth' => $braceDepth + 1, 'symIdx' => $symIdx];

                // Check extends / implements
                for ($k = $ni + 1; $k < min($count, $ni + 24); $k++) {
                    $kt = $tokens[$k];
                    if ($kt === '{' || $kt === ';') break;
                    if (is_array($kt) && ($kt[0] === T_EXTENDS || $kt[0] === T_IMPLEMENTS)) {
                        for ($m = $k + 1; $m < min($count, $k + 16); $m++) {
                            $mt = $tokens[$m];
                            if ($mt === '{' || $mt === ';') break;
                            if (is_array($mt) && ($mt[0] === T_EXTENDS || $mt[0] === T_IMPLEMENTS)) break;
                            if (is_array($mt) && $mt[0] === T_STRING) {
                                $addRelation($name, $mt[1], 'inherits', $line, 'exact');
                            }
                        }
                    }
                }
            }
            continue;
        }

        // 2. Function / Method declarations
        if ($id === T_FUNCTION) {
            [$ni, $nt] = nextSigToken($tokens, $i + 1, $count);
            if ($nt === '&') {
                [$ni, $nt] = nextSigToken($tokens, $ni + 1, $count);
            }
            if (is_array($nt) && $nt[0] === T_STRING) {
                $name = $nt[1];
                $owner = $currentClassName();
                $kind = $owner ? 'method' : 'function';
                $sig = trim(substr($lines[$line - 1] ?? '', 0, 180));

                // Check visibility (public/protected/private) and detect abstract/interface methods ending in ';'
                $exported = true;
                for ($p = $i - 1; $p >= max(0, $i - 8); $p--) {
                    $pt = $tokens[$p];
                    if ($pt === ';' || $pt === '{' || $pt === '}') break;
                    if (is_array($pt) && $pt[0] === T_PRIVATE) {
                        $exported = false;
                        break;
                    }
                }

                $symIdx = count($symbols);
                $symbols[] = [
                    'name' => $name,
                    'kind' => $kind,
                    'line' => $line,
                    'endLine' => $line,
                    'signature' => $sig,
                    'exported' => $exported,
                    'parentName' => $owner,
                ];

                // Capture typed parameters for local type inference: function foo(WhatsAppManager $wa)
                $paramTypes = [];
                $depth = 0;
                $lastType = null;
                $hasBody = true;
                for ($k = $ni + 1; $k < min($count, $ni + 80); $k++) {
                    $kt = $tokens[$k];
                    if ($kt === '(') { $depth++; continue; }
                    if ($kt === ')') {
                        $depth--;
                        if ($depth <= 0) {
                            // Check if abstract / interface signature ending with ';'
                            for ($s = $k + 1; $s < min($count, $k + 16); $s++) {
                                if ($tokens[$s] === '{') { $hasBody = true; break; }
                                if ($tokens[$s] === ';') { $hasBody = false; break; }
                            }
                            break;
                        }
                        continue;
                    }
                    if (is_array($kt) && $kt[0] === T_STRING && ctype_upper($kt[1][0])) {
                        $lastType = $kt[1];
                    } elseif (is_array($kt) && $kt[0] === T_VARIABLE && $lastType) {
                        $paramTypes[$kt[1]] = $lastType;
                        $lastType = null;
                    } elseif ($kt === ',') {
                        $lastType = null;
                    }
                }

                if ($hasBody) {
                    $funcStack[] = ['name' => $name, 'depth' => $braceDepth + 1, 'types' => $paramTypes, 'symIdx' => $symIdx];
                }
            }
            continue;
        }

        // 3. require / require_once / include / include_once with __DIR__ and dirname(__DIR__)
        if ($id === T_REQUIRE || $id === T_REQUIRE_ONCE || $id === T_INCLUDE || $id === T_INCLUDE_ONCE) {
            $expr = '';
            $upLevels = 0;
            $hasDir = false;
            $quotedPath = null;
            for ($k = $i + 1; $k < min($count, $i + 25); $k++) {
                $kt = $tokens[$k];
                if ($kt === ';') break;
                if (is_array($kt)) {
                    if ($kt[0] === T_DIR) $hasDir = true;
                    if ($kt[0] === T_STRING && strtolower($kt[1]) === 'dirname') $upLevels++;
                    if ($kt[0] === T_CONSTANT_ENCAPSED_STRING) {
                        $unq = trim($kt[1], "'\"");
                        if (str_ends_with(strtolower($unq), '.php')) {
                            $quotedPath = ltrim(str_replace('\\', '/', $unq), '/');
                        }
                    }
                    $expr .= $kt[1];
                } else {
                    $expr .= $kt;
                }
            }
            if ($quotedPath) {
                if ($upLevels >= 2) {
                    $imports[] = '../../' . $quotedPath;
                } elseif ($upLevels === 1) {
                    $imports[] = '../' . $quotedPath;
                } elseif ($hasDir) {
                    $imports[] = './' . $quotedPath;
                } else {
                    $imports[] = $quotedPath;
                }
            }
            continue;
        }

        // 3.5. PHP `use Namespace\Class;` imports for PSR-4 resolution
        if ($id === T_USE && empty($funcStack)) {
            $fqcn = '';
            for ($k = $i + 1; $k < min($count, $i + 20); $k++) {
                $kt = $tokens[$k];
                if ($kt === ';' || $kt === ',' || $kt === '{') break;
                if (is_array($kt) && in_array($kt[0], [T_STRING, T_NS_SEPARATOR, T_NAME_QUALIFIED, T_NAME_FULLY_QUALIFIED], true)) {
                    $fqcn .= $kt[1];
                }
            }
            if ($fqcn) {
                $parts = explode('\\', ltrim($fqcn, '\\'));
                $clsTail = end($parts);
                if ($clsTail && strlen($clsTail) >= 2) {
                    $imports[] = $clsTail . '.php';
                }
            }
            continue;
        }

        // 4. Local type inference: $svc = new ClassName(...) and $this->prop = new ClassName(...)
        if ($id === T_VARIABLE) {
            [$ai, $at] = nextSigToken($tokens, $i + 1, $count);
            if ($at === '=') {
                [$ni, $nt] = nextSigToken($tokens, $ai + 1, $count);
                if (is_array($nt) && $nt[0] === T_NEW) {
                    [$ci, $ct] = nextSigToken($tokens, $ni + 1, $count);
                    if (is_array($ct) && ($ct[0] === T_STRING || $ct[0] === T_NAME_QUALIFIED)) {
                        $parts = explode('\\', $ct[1]);
                        $setVarType($text, end($parts));
                    }
                }
            } elseif ($text === '$this' && is_array($at) && $at[0] === T_OBJECT_OPERATOR) {
                [$pi, $pt] = nextSigToken($tokens, $ai + 1, $count);
                if (is_array($pt) && $pt[0] === T_STRING) {
                    [$eqi, $eqt] = nextSigToken($tokens, $pi + 1, $count);
                    if ($eqt === '=') {
                        [$ni, $nt] = nextSigToken($tokens, $eqi + 1, $count);
                        if (is_array($nt) && $nt[0] === T_NEW) {
                            [$ci, $ct] = nextSigToken($tokens, $ni + 1, $count);
                            if (is_array($ct) && ($ct[0] === T_STRING || $ct[0] === T_NAME_QUALIFIED)) {
                                $parts = explode('\\', $ct[1]);
                                $setVarType('$this->' . $pt[1], end($parts));
                            }
                        }
                    }
                }
            }
            continue;
        }

        // 5. SQL table extraction from PHP string literals with READ / WRITE classification
        if ($id === T_CONSTANT_ENCAPSED_STRING || $id === T_ENCAPSED_AND_WHITESPACE) {
            if (preg_match('/\b(SELECT|INSERT|REPLACE|UPDATE|DELETE|JOIN)\b/i', $text)) {
                $sqlOp = 'SQL';
                if (preg_match('/\b(INSERT|REPLACE)\b/i', $text)) $sqlOp = 'WRITE:INSERT';
                elseif (preg_match('/\bUPDATE\b/i', $text)) $sqlOp = 'WRITE:UPDATE';
                elseif (preg_match('/\bDELETE\b/i', $text)) $sqlOp = 'WRITE:DELETE';
                elseif (preg_match('/\bSELECT\b/i', $text)) $sqlOp = 'READ:SELECT';

                if (preg_match_all($sqlRegex, $text, $matches)) {
                    $src = $currentScopeName();
                    foreach ($matches[1] as $tbl) {
                        $low = strtolower($tbl);
                        if (strlen($tbl) >= 2 && !isset($sqlSkip[$low])) {
                            $dbQueries[] = [
                                'table' => $tbl,
                                'op' => $sqlOp,
                                'sourceName' => $src,
                                'line' => $line,
                            ];
                        }
                    }
                }
            }
            continue;
        }

        // 6. Function & method calls with exact scope/owner awareness
        if ($id === T_STRING) {
            [$ni, $nt] = nextSigToken($tokens, $i + 1, $count);
            if ($nt !== '(') continue;

            [$pi, $pt] = prevSigToken($tokens, $i - 1);
            // Skip declarations
            if (is_array($pt) && in_array($pt[0], [T_FUNCTION, T_CLASS, T_NEW, T_INTERFACE, T_TRAIT], true)) {
                continue;
            }
            $lower = strtolower($text);
            if (strlen($text) < 2) continue;

            $src = $currentScopeName();

            // Object method call: $obj->method()
            if (is_array($pt) && ($pt[0] === T_OBJECT_OPERATOR || (defined('T_NULLSAFE_OBJECT_OPERATOR') && $pt[0] === T_NULLSAFE_OBJECT_OPERATOR))) {
                if (isset($pdoSkipMethods[$lower])) continue;
                [$oi, $ot] = prevSigToken($tokens, $pi - 1);
                $owner = null;
                $conf = 'inferred';
                if (is_array($ot) && $ot[0] === T_VARIABLE) {
                    if ($ot[1] === '$this') {
                        $owner = $currentClassName();
                        if ($owner) $conf = 'exact';
                    } else {
                        $owner = $lookupVarType($ot[1]);
                        if ($owner) $conf = 'exact';
                    }
                }
                $addRelation($src, $text, 'calls', $line, $conf, $owner);
                continue;
            }

            // Static method call: ClassName::method()
            if (is_array($pt) && $pt[0] === T_DOUBLE_COLON) {
                if (isset($pdoSkipMethods[$lower])) continue;
                [$oi, $ot] = prevSigToken($tokens, $pi - 1);
                $owner = null;
                $conf = 'inferred';
                if (is_array($ot) && $ot[0] === T_STRING) {
                    $owner = in_array(strtolower($ot[1]), ['self', 'static', 'parent'], true)
                        ? $currentClassName()
                        : $ot[1];
                    if ($owner) $conf = 'exact';
                }
                $addRelation($src, $text, 'calls', $line, $conf, $owner);
                continue;
            }

            // Plain function call
            if (isset($stopCalls[$lower])) continue;
            $addRelation($src, $text, 'calls', $line, 'inferred', null);
        }
    }

    // Extract fetch('...api/...'), $.ajax, <form action="...php">, and Alpine x-data/@click references
    if (stripos($source, '<') !== false) {
        if (preg_match_all('/\bfetch\s*\(\s*[`"\']([^`"\']*\/?api\/[^`"\']*)[`"\']/i', $source, $fm, PREG_OFFSET_CAPTURE)) {
            foreach ($fm[1] as $hit) {
                $url = strtok(trim($hit[0]), '?');
                if ($url && strlen($url) >= 3) {
                    $ln = substr_count(substr($source, 0, $hit[1]), "\n") + 1;
                    $apiCalls[] = [
                        'method' => 'ANY',
                        'path' => $url,
                        'sourceName' => $baseName,
                        'line' => $ln,
                    ];
                }
            }
        }
        if (preg_match_all('/\.ajax\s*\(\s*\{[^}]*\burl\s*:\s*[`"\']([^`"\']+)[`"\']/i', $source, $am, PREG_OFFSET_CAPTURE)) {
            foreach ($am[1] as $hit) {
                $url = strtok(trim($hit[0]), '?');
                if ($url && strlen($url) >= 3) {
                    $ln = substr_count(substr($source, 0, $hit[1]), "\n") + 1;
                    $apiCalls[] = [
                        'method' => 'ANY',
                        'path' => $url,
                        'sourceName' => $baseName,
                        'line' => $ln,
                    ];
                }
            }
        }
        if (preg_match_all('/<form\b[^>]*\baction\s*=\s*["\']([^"\']*\.php[^"\']*)["\']/i', $source, $formM, PREG_OFFSET_CAPTURE)) {
            foreach ($formM[1] as $hit) {
                $url = strtok(trim($hit[0]), '?');
                if ($url && strlen($url) >= 4 && strpos($url, '<?') === false) {
                    $ln = substr_count(substr($source, 0, $hit[1]), "\n") + 1;
                    $apiCalls[] = [
                        'method' => 'POST',
                        'path' => $url,
                        'sourceName' => $baseName,
                        'line' => $ln,
                    ];
                }
            }
        }
        // HTMX attributes: hx-get / hx-post / hx-put / hx-delete
        if (preg_match_all('/\bhx-(get|post|put|patch|delete)\s*=\s*["\']([^"\']+)["\']/i', $source, $hxM, PREG_OFFSET_CAPTURE)) {
            foreach ($hxM[2] as $idx => $hit) {
                $url = strtok(trim($hit[0]), '?');
                if ($url && strlen($url) >= 3 && strpos($url, '<?') === false) {
                    $ln = substr_count(substr($source, 0, $hit[1]), "\n") + 1;
                    $apiCalls[] = [
                        'method' => strtoupper($hxM[1][$idx][0]),
                        'path' => $url,
                        'sourceName' => $baseName,
                        'line' => $ln,
                    ];
                }
            }
        }
    }

    // Extract inline <script> blocks (with exact start line) so JS/Alpine functions inside .php are indexed
    $inlineScripts = [];
    if (stripos($source, '<script') !== false) {
        if (preg_match_all('/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/i', $source, $sm, PREG_OFFSET_CAPTURE)) {
            foreach ($sm[1] as $hit) {
                $body = $hit[0];
                $offset = $hit[1];
                if (strlen(trim($body)) < 8) continue;
                $startLine = substr_count(substr($source, 0, $offset), "\n") + 1;
                $inlineScripts[] = [
                    'startLine' => $startLine,
                    'code' => $body,
                ];
            }
        }
    }

    $results[$filePath] = [
        'totalLines' => $totalLines,
        'symbols' => $symbols,
        'imports' => array_values(array_unique($imports)),
        'relations' => $relations,
        'dbQueries' => $dbQueries,
        'apiCalls' => $apiCalls,
        'inlineScripts' => $inlineScripts,
    ];
}

echo json_encode($results, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
