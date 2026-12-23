"""Extract bounded diagnostics only from the current build's reports."""
import hashlib
import json
import pathlib
import re
import sys
import xml.etree.ElementTree as ET


def clean(text):
    text = re.sub(r'\x1b\[[0-9;]*m', '', text).replace('\r', '')
    return re.sub(r'(?im)^.*(?:password|passwd|secret|token|authorization|cookie|jdbc:|://[^/\s]+@|request body|api[-_]?key).*$', '[redacted]', text)


def extract(data):
    reason = data.get('reason')
    outcome = {'timeout': 'timeout', 'dependency': 'environment', 'compile': 'compile-error'}.get(reason)
    found = []
    methods = set()
    rows = {}
    cases = []
    failures = errors = 0
    if not outcome:
        try:
            for report in data['xml']:
                path = pathlib.Path(report['file'])
                if path.is_symlink() or path.stat().st_size > 16_000_000:
                    raise ValueError()
                raw = path.read_bytes()
                if hashlib.sha256(raw).hexdigest() != report['hash'] or b'\0' in raw or re.search(br'<!DOCTYPE|<!ENTITY', raw, re.I):
                    raise ValueError()
                for case in ET.fromstring(raw).iter('testcase'):
                    if data.get('full'):
                        cls, label = case.get('classname', ''), case.get('name', '')
                        key = cls + '#' + label
                        if not re.fullmatch(r'[\w.$]+#[\w$]+(?:\([^()]*\))?(?:\[[^\]]+\])?', key):
                            raise ValueError()
                        issues = [i for i in case if i.tag in ('failure', 'error', 'skipped')]
                        if len(issues) > 1:
                            raise ValueError()
                        kind, signature = 'pass', ''
                        if issues:
                            issue = issues[0]
                            kind = issue.tag
                            message = (issue.get('message') or issue.text or '').strip().split('\n')[0]
                            if kind != 'skipped' and (not issue.get('type') or not message):
                                raise ValueError()
                            if message or issue.get('type'):
                                signature = hashlib.sha256((issue.get('type', '') + '\0' + message).encode()).hexdigest()
                        method = cls + '#' + label.split('(')[0].split('[')[0]
                        cases.append([method, hashlib.sha256(key.encode()).hexdigest(), kind, signature])
                    if data.get('collectMethods'):
                        name = case.get('classname', '') + '#' + case.get('name', '').split('(')[0].split('[')[0]
                        if re.fullmatch(r'[\w.$]+#[\w$]+', name):
                            row = rows.setdefault(name,dict(total=0,skipped=0,errors=0,failures=0,exceptions=[]))
                            row['total'] += 1
                            if case.find('skipped') is None:
                                methods.add(name)
                            else:
                                row['skipped'] += 1
                            for tag in ('failure', 'error'):
                                for issue in case.findall(tag):
                                    row[tag+'s'] += 1
                                    if tag == 'failure':
                                        row.setdefault('failedRows', []).append(row['total'])
                                    kind = issue.get('type', '')[:120]
                                    if kind not in row['exceptions']:
                                        row['exceptions'].append(kind)
                    for error in case:
                        if error.tag not in ('failure', 'error'):
                            continue
                        failures += error.tag == 'failure'
                        errors += error.tag == 'error'
                        text = clean(error.text or error.get('message', ''))
                        item = dict(test=clean(case.get('classname', ''))[:120], method=clean(case.get('name', ''))[:100],
                                    exception=clean(error.get('type', ''))[:100])
                        match = re.search(r'expected\s*:?\s*(.*?)\s+but (?:was|is)\s*:?\s*([^\n]+)', text, re.I | re.S)
                        if match:
                            item.update(expected=match[1][:100], actual=match[2][:100])
                        else:
                            item['message'] = text[:180]
                        frames = re.findall(r'(?m)^\s*at ((?!java\.|jdk\.|org\.junit|org\.apache\.maven).*?\.java:\d+\))', text)
                        item['frames'] = [line[:110] for line in frames[:3]]
                        if len(found) < 3 and item not in found:
                            found.append(item)
            if data.get('exitCode') == 0:
                return dict(outcome='pass', rows=rows, cases=cases, methods=sorted(methods) if not errors and not failures else [])
            if found and (data.get('lastSummary') or [])[1:3] == [failures, errors]:
                result = dict(source='xml', failures=found, errors=errors, assertions=failures,
                              outcome='test-error' if errors else 'assertion-failure')
                while len(json.dumps(result, ensure_ascii=False)) > 1900 and found:
                    found.pop()
                result['omitted'] = failures + errors - len(found)
                result['truncated'] = bool(result['omitted'])
                if data.get('collectMethods'):
                    result['rows'] = rows
                    result['cases'] = cases
                return result
        except (ET.ParseError, ValueError, OSError, LookupError):
            pass
    if data.get('exitCode') == 0:
        return dict(outcome='pass')
    with open(data['output'], 'rb') as log:
        log.seek(max(0, log.seek(0, 2) - 262144))
        raw = log.read()
    try:
        text = raw.decode('utf8')
    except UnicodeDecodeError:
        text = raw.decode('gb18030', 'replace')
    lines = clean(text).splitlines()
    relevant = [line for line in lines if re.search(r'Caused by:|\[ERROR\]|expected:|but was:|\.java:\[', line)]
    if outcome == 'compile-error':
        for line in relevant:
            match = re.search(r'([^/\\\s]+\.java):\[(\d+),(\d+)\]\s*(.*)', line)
            if match:
                return dict(outcome=outcome, source='log', file=match[1][:180], line=int(match[2]),
                            column=int(match[3]), message=match[4][:900], truncated=len(match[4]) > 900)
    roots = [line for line in relevant if 'Caused by:' in line]
    summary = '\n'.join(roots[-1:] + (relevant[:14] or lines[-6:]))
    return dict(outcome=outcome or 'unknown', source='log', message=summary[:1600] or 'no diagnostic',
                truncated=len(summary) > 1600 or len(relevant) > 14)


if __name__ == '__main__':
    print(json.dumps(extract(json.loads(sys.stdin.buffer.read()))))
