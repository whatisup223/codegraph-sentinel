import ast
import json
import os
import re
import sys

STOP_CALLS = {
    "print", "len", "range", "str", "int", "float", "bool", "list", "dict", "set", "tuple",
    "type", "isinstance", "issubclass", "hasattr", "getattr", "setattr", "delattr",
    "enumerate", "zip", "map", "filter", "sorted", "reversed", "sum", "min", "max",
    "abs", "round", "open", "super", "repr", "format", "input", "id", "hash", "dir",
    "vars", "all", "any", "next", "iter", "object", "property", "classmethod", "staticmethod",
}

SQL_RE = re.compile(r"\b(?:FROM|JOIN|INTO|UPDATE)\s+[`\"']?([A-Za-z_][A-Za-z0-9_]*)[`\"']?", re.I)
SQL_SKIP = {
    "select", "where", "values", "set", "from", "null", "true", "false", "dual",
    "table", "only", "as", "on", "and", "or", "not", "inner", "left", "right",
    "outer", "cross", "group", "order", "having", "limit", "offset", "union",
}

def classify_sql(s: str) -> str:
    if re.search(r"\b(INSERT|REPLACE)\b", s, re.I):
        return "WRITE:INSERT"
    if re.search(r"\bUPDATE\b", s, re.I):
        return "WRITE:UPDATE"
    if re.search(r"\bDELETE\b", s, re.I):
        return "WRITE:DELETE"
    if re.search(r"\bSELECT\b", s, re.I):
        return "READ:SELECT"
    return "SQL"

def parse_file(file_path: str):
    if not os.path.isfile(file_path):
        return None
    with open(file_path, "r", encoding="utf-8", errors="ignore") as f:
        source = f.read()
    lines = source.splitlines()
    try:
        tree = ast.parse(source, filename=file_path)
    except SyntaxError:
        return None

    base = os.path.basename(file_path)
    symbols = []
    imports = set()
    relations = []
    db_queries = []
    seen_rel = set()

    def sig(line_no: int) -> str:
        if 1 <= line_no <= len(lines):
            return lines[line_no - 1].strip()[:180]
        return ""

    def add_rel(src, tgt, kind, line_no, conf, owner=None):
        key = (src, tgt, kind, owner or "")
        if key in seen_rel:
            return
        seen_rel.add(key)
        relations.append({
            "sourceName": src,
            "targetName": tgt,
            "kind": kind,
            "line": line_no,
            "confidence": conf,
            "targetOwner": owner,
        })

    def visit(node, scope_name, current_class, local_types):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imports.add(alias.name)
        elif isinstance(node, ast.ImportFrom):
            if node.module:
                imports.add(node.module)
        elif isinstance(node, ast.ClassDef):
            end_line = getattr(node, "end_lineno", node.lineno) or node.lineno
            symbols.append({
                "name": node.name,
                "kind": "class",
                "line": node.lineno,
                "endLine": end_line,
                "signature": sig(node.lineno),
                "exported": not node.name.startswith("_"),
                "parentName": None,
            })
            for b in node.bases:
                if isinstance(b, ast.Name):
                    add_rel(node.name, b.id, "inherits", node.lineno, "exact")
            for stmt in node.body:
                visit(stmt, node.name, node.name, dict(local_types))
            return
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            end_line = getattr(node, "end_lineno", node.lineno) or node.lineno
            kind = "method" if current_class else "function"
            symbols.append({
                "name": node.name,
                "kind": kind,
                "line": node.lineno,
                "endLine": end_line,
                "signature": sig(node.lineno),
                "exported": not node.name.startswith("_"),
                "parentName": current_class,
            })
            # Extract FastAPI / Flask route decorators
            for dec in node.decorator_list:
                if isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute):
                    method = dec.func.attr.upper()
                    if method in ("GET", "POST", "PUT", "PATCH", "DELETE", "ROUTE") and dec.args:
                        arg0 = dec.args[0]
                        if isinstance(arg0, ast.Constant) and isinstance(arg0.value, str):
                            symbols.append({
                                "name": f"{method} {arg0.value}",
                                "kind": "route",
                                "line": dec.lineno,
                                "endLine": dec.lineno,
                                "signature": sig(dec.lineno),
                                "exported": True,
                                "parentName": current_class,
                            })
            fn_types = dict(local_types)
            for arg in node.args.args:
                if isinstance(arg.annotation, ast.Name):
                    fn_types[arg.arg] = arg.annotation.id
            for stmt in node.body:
                visit(stmt, node.name, current_class, fn_types)
            return
        elif isinstance(node, ast.Assign) and isinstance(node.value, ast.Call):
            if isinstance(node.value.func, ast.Name):
                for tgt in node.targets:
                    if isinstance(tgt, ast.Name):
                        local_types[tgt.id] = node.value.func.id
        elif isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name):
                name = node.func.id
                if name not in STOP_CALLS and len(name) >= 2:
                    add_rel(scope_name, name, "calls", node.lineno, "inferred")
            elif isinstance(node.func, ast.Attribute):
                attr = node.func.attr
                owner = None
                conf = "inferred"
                if isinstance(node.func.value, ast.Name):
                    vname = node.func.value.id
                    if vname in ("self", "cls") and current_class:
                        owner = current_class
                        conf = "exact"
                    elif vname in local_types:
                        owner = local_types[vname]
                        conf = "exact"
                if attr not in STOP_CALLS and len(attr) >= 2:
                    add_rel(scope_name, attr, "calls", node.lineno, conf, owner)
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            s = node.value
            if re.search(r"\b(SELECT|INSERT|UPDATE|DELETE)\b", s, re.I):
                op = classify_sql(s)
                for tbl in SQL_RE.findall(s):
                    if len(tbl) >= 2 and tbl.lower() not in SQL_SKIP:
                        db_queries.append({
                            "table": tbl,
                            "op": op,
                            "sourceName": scope_name,
                            "line": getattr(node, "lineno", 1),
                        })

        for child in ast.iter_child_nodes(node):
            visit(child, scope_name, current_class, local_types)

    visit(tree, base, None, {})
    return {
        "totalLines": len(lines),
        "symbols": symbols,
        "imports": sorted(imports),
        "relations": relations,
        "dbQueries": db_queries,
        "apiCalls": [],
    }

def main():
    raw = sys.stdin.read()
    files = json.loads(raw) if raw.strip() else []
    out = {}
    for fp in files:
        res = parse_file(fp)
        if res is not None:
            out[fp] = res
    sys.stdout.write(json.dumps(out))

if __name__ == "__main__":
    main()
