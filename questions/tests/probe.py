"""Check a local marketplace package using the bundled Codex in an isolated home."""
import json,os,pathlib,signal,subprocess,tempfile
signal.alarm(45)
root=pathlib.Path(__file__).resolve().parents[2]
cli='/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
with tempfile.TemporaryDirectory() as temp:
    env=dict(PATH=os.environ['PATH'],HOME=temp,CODEX_HOME=temp,TMPDIR=temp)
    for args in [['marketplace','add',str(root)],['add','codex-easiclass-question@codex-easiclass-question']]:
        subprocess.run([cli,'plugin',*args],env=env,cwd=temp,check=True,stdout=subprocess.DEVNULL)
    config=pathlib.Path(temp)/'plugins/data/codex-easiclass-question/question.json'
    config.parent.mkdir(parents=True,exist_ok=True)
    config.write_bytes((root/'question.example.json').read_bytes())
    config.chmod(0o600)
    p=subprocess.Popen([cli,'app-server'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,env=env,cwd=temp)
    def send(method,params,i=None):
        msg=dict(method=method,params=params,jsonrpc='2.0')
        if i is not None:msg['id']=i
        p.stdin.write(json.dumps(msg)+'\n');p.stdin.flush()
        if i is None:return
        for line in p.stdout:
            r=json.loads(line)
            if r.get('id')==i:
                if 'error' in r:raise Exception(r['error'])
                return r['result']
        raise Exception('No response')
    try:
        info=send('initialize',{'clientInfo':{'name':'questions_check','version':'1.0.0'},'capabilities':{'experimentalApi':True}},1)
        send('initialized',{})
        plugin=send("plugin/read",{"marketplacePath":str(root/".agents/plugins/marketplace.json"),"pluginName":"codex-easiclass-question"},4)["plugin"]["summary"]["interface"]
        assert plugin["displayName"]=="问题"
        for key in ["logo","composerIcon"]:
            assert plugin[key] and pathlib.Path(plugin[key]).is_file()
        print("PASS name + logo + composerIcon")
        servers=send('mcpServerStatus/list',{},2)['data']
        print('servers:',[(s['name'],list(s['tools'])) for s in servers if 'questions' in s['name']])
        s=next(s for s in servers if 'open_questions' in s['tools'])
        meta=s['tools']['open_questions']['_meta']
        assert [e['type'] for e in meta['openai/ui']['entrypoints']]==['global','thread']
        resource=send('mcpServer/resource/read',{'server':s['name'],'uri':meta['ui']['resourceUri']},3)
        assert meta['ui']['resourceUri']==meta['openai/outputTemplate']=='ui://questions/inbox-v1.html'
        alias='ui://questions/inbox-0123456789abcdef0123.html'
        cached=send('mcpServer/resource/read',{'server':s['name'],'uri':alias},5)
        assert cached['contents'][0]==dict(resource['contents'][0],uri=alias)
        print('PASS cached resource URI through Codex app-server')
        csp=resource['contents'][0]['_meta']['ui']['csp']
        assert csp['resourceDomains']==['https://forms.example.org']
        print('PASS attachment resource policy scoped to configured origin')
        html=resource['contents'][0]['text']
        assert '__VIEW_KEY__' not in html and '我的问题' in html
        print('PASS: temporary install, Codex discovery, global & thread metadata, HTML read',len(html))
    finally:
        p.stdin.close()
        try:p.wait(timeout=3)
        except subprocess.TimeoutExpired:p.terminate()
