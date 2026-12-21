"""Verify the installed server. Uses only queries and local automatic cache sync."""
import os,tempfile,subprocess,signal,json,re,pathlib,time
signal.alarm(80)
root=pathlib.Path.home()/'.codex/plugins/cache/codex-easiclass-question/codex-easiclass-question/1.2.1'
server=json.loads((root/'.mcp.json').read_text())['mcpServers']['questions']
isolated=tempfile.TemporaryDirectory()
p=subprocess.Popen([server['command'],*server['args']],cwd=root,env=dict(os.environ,CODEX_HOME=isolated.name),stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
def send(method,**params):
    p.stdin.write(json.dumps(dict(id=1,jsonrpc='2.0',method=method,params=params))+'\n')
    p.stdin.flush()
    return json.loads(p.stdout.readline())['result']
try:
    send('initialize',protocolVersion='2025-11-25')
    uri=send('resources/list')['resources'][0]['uri']
    html=send('resources/read',uri=uri)['contents'][0]['text']
    view=re.search(r"view:\s*['\"]([a-f0-9-]{36})",html)[1]
    def read(action,**fields):
        data=send('tools/call',name='questions_read',arguments={'view':view,'payload':json.dumps(dict(action=action,**fields))})
        if data.get('isError'):raise Exception(data['content'][0]['text'])
        return json.loads(data['content'][0]['text'])
    board=read('list')
    assert not board["member"] and not board["questions"]
    for action in ("directory","index","profiles","preferences"):
        try:read(action)
        except Exception as e:assert "请先填写成员编号" in str(e)
        else:raise AssertionError(action)
    print("PASS installed MCP: no default member, restricted until setup. Gateway configured:",board["configured"])
finally:
    p.stdin.close()
    try:p.wait(timeout=3)
    except subprocess.TimeoutExpired:p.terminate()
