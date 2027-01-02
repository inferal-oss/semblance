# Writes the briefs' data (data/*.ttl): `python3 bench/agents/data/make.py`. Fixed, so runs compare.
import random, pathlib, json
out = pathlib.Path(__file__).parent
H = '''@prefix ex: <https://example.org/app#> .
@prefix d: <https://example.org/data#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

'''
q = lambda s: json.dumps(s, ensure_ascii=False)
def write(n, t): (out / f'{n}.ttl').write_text(H + t)

r = random.Random(7)
t = '''d:deck a d:Document ; rdfs:label "Series A deck" ; d:folder d:investors ; d:pages 18 .
d:investors a d:Folder ; rdfs:label "Investors" ; d:folder d:fundraising .
d:fundraising a d:Folder ; rdfs:label "Fundraising" .
d:totals d:visits 24 ; d:visitsBefore 17 ; d:visitors 9 ; d:visitorsBefore 8 ; d:averageMinutes 6.4 ; d:averageMinutesBefore 7.1 ; d:completion 71 ; d:completionBefore 64 .
d:storage d:usedGB 8.6 ; d:limitGB 10 .
'''
for i in range(14): t += f'd:day{i+1} a d:Day ; d:date "2026-12-{i+3:02d}"^^xsd:date ; d:count {r.choice([0,1,1,2,2,3,4])} .\n'
P = [('Maya Okafor','Northwind Ventures','Lagos'),('Daniel Reyes','Harbor Capital','Madrid'),('Ines Duarte','Alder Partners','Lisbon'),('Tom Becker','Harbor Capital','Berlin'),('Yuki Tanaka','Kite Fund','Osaka'),('Priya Nair','Northwind Ventures','Bengaluru'),('Lena Vogel','Fjord Seed','Oslo'),('Omar Haddad','Kite Fund','Amman')]
for i in range(16):
    n,co,ci = P[i % 8]; m = r.randint(1,17)
    t += f'd:visit{i+1} a d:Visit ; d:visitor {q(n)} ; d:company {q(co)} ; d:city {q(ci)} ; d:at "2026-12-{16-i*3//4:02d}T{r.randint(8,20):02d}:{r.randint(10,59)}:00Z"^^xsd:dateTime ; d:minutes {m} ; d:pagesRead {min(18,m+1)} .\n'
E = ['Opened the link','Entered their email','Read pages 1 to 6','Spent 3 minutes on page 7, Pricing','Downloaded the deck','Forwarded the link','Closed the document']
for v in range(1,17):
    for k,e in enumerate(E[:3+v%5]): t += f'd:visit{v}-step{k+1} a d:Step ; d:visit d:visit{v} ; rdfs:label {q(e)} ; d:minute {k*2} ; d:order {k+1} .\n'
for i,(w,s,x) in enumerate([('Northwind Ventures','active','2027-01-15'),('Harbor Capital','expiring','2026-12-18'),('Alder Partners','active','2027-02-01'),('Kite Fund','revoked','2026-12-01')]):
    t += f'd:link{i+1} a d:ShareLink ; d:for {q(w)} ; d:status {q(s)} ; d:expires "{x}"^^xsd:date ; d:url "https://share.example/{i+1}x7f" .\n'
write('sharing', t)

t = ''
G = {'Program':['Rule','Fact'],'Rule':['Head','Body'],'Fact':['Atom'],'Head':['Atom'],'Body':['Literal'],'Literal':['Atom','Comparison'],'Atom':['Name','Term'],'Comparison':['Term'],'Term':['Name','Number','Text']}
D = {'Program':'(Rule | Fact)*','Rule':'Head ":-" Body "."','Fact':'Atom "."','Head':'Atom','Body':'Literal ("," Literal)*','Literal':'"not"? Atom | Comparison','Atom':'Name "(" Term ("," Term)* ")"','Comparison':'Term ("<" | "=" | ">") Term','Term':'Name | Number | Text'}
for n in G: t += f'd:g{n} a d:Production ; rdfs:label {q(n)} ; d:definition {q(D[n])} ; d:uses {", ".join("d:g"+u for u in G[n])} .\n'
for n in ('Name','Number','Text'): t += f'd:g{n} a d:Production , d:Terminal ; rdfs:label {q(n)} .\n'
L = {'text':[('split','split(text, by) -> list','Cuts a text at every separator.',[('text','Text',1,'the text to cut'),('by','Text',1,'the separator'),('limit','Number',0,'at most this many parts')],'0.1',0),('lower','lower(text) -> text','The text in lower case.',[('text','Text',1,'any text')],'0.1',0),('find','find(text, part) -> number','Where a part first occurs, or -1.',[('text','Text',1,'where to look'),('part','Text',1,'what to look for')],'0.2',1)],
 'math':[('round','round(x, digits) -> number','Rounds half to even.',[('x','Number',1,'the number'),('digits','Number',0,'digits after the point, 0 if not given')],'0.1',0),('clamp','clamp(x, low, high) -> number','Keeps a number within bounds.',[('x','Number',1,'the number'),('low','Number',1,'the lower bound'),('high','Number',1,'the upper bound')],'0.3',0)],
 'time':[('now','now() -> time','The time of the transaction.',[],'0.2',0),('between','between(t, from, to) -> bool','Whether a time falls in a period.',[('t','Time',1,'the time'),('from','Time',1,'the start, included'),('to','Time',1,'the end, not included')],'0.3',0)]}
for m,F in L.items():
    t += f'd:m-{m} a d:Module ; rdfs:label {q(m)} .\n'
    for n,s,w,ps,v,dep in F:
        t += f'd:f-{n} a d:Function ; d:module d:m-{m} ; rdfs:label {q(n)} ; d:signature {q(s)} ; rdfs:comment {q(w)} ; d:since {q(v)} ; d:deprecated {"true" if dep else "false"} .\n'
        for i,(pn,pt,req,pw) in enumerate(ps): t += f'd:p-{n}-{pn} a d:Parameter ; d:function d:f-{n} ; rdfs:label {q(pn)} ; d:type {q(pt)} ; d:required {"true" if req else "false"} ; rdfs:comment {q(pw)} ; d:order {i+1} .\n'
for i,(l,c) in enumerate([('Rill','ancestor(X, Y) :- parent(X, Y).\nancestor(X, Z) :- parent(X, Y), ancestor(Y, Z).'),('SQL','WITH RECURSIVE ancestor(x, y) AS (\n  SELECT x, y FROM parent\n  UNION\n  SELECT p.x, a.y FROM parent p JOIN ancestor a ON p.y = a.x\n) SELECT * FROM ancestor;'),('Datalog','ancestor(X, Y) <- parent(X, Y).\nancestor(X, Z) <- parent(X, Y), ancestor(Y, Z).')]): t += f'd:example{i+1} a d:Example ; rdfs:label {q(l)} ; d:code {q(c)} ; d:order {i+1} .\n'
for i,(a,b) in enumerate([('Does the order of rules matter?','No. Every rule that applies does, until nothing new follows.'),('Why is my rule refused as unsafe?','A variable in the head or under not must also occur in a positive atom of the body.'),('Can rules be recursive?','Yes, as long as the recursion does not go through not.')]): t += f'd:faq{i+1} a d:Question ; rdfs:label {q(a)} ; d:answer {q(b)} ; d:order {i+1} .\n'
for i,(v,dt,w) in enumerate([('0.3','2026-11-20','Adds clamp and between. find is deprecated.'),('0.2','2026-08-02','Adds find and now. Errors name the rule.'),('0.1','2026-04-11','First release.')]): t += f'd:release{i+1} a d:Release ; rdfs:label {q(v)} ; d:date "{dt}"^^xsd:date ; rdfs:comment {q(w)} .\n'
for k,w in [('Ctrl+K','Jump to anything'),('Ctrl+C','Copy the example'),('[','Previous function'),(']','Next function')]: t += f'd:key-{w.split()[0].lower()+w.split()[-1].lower()} a d:Shortcut ; d:keys {q(k)} ; rdfs:label {q(w)} .\n'
write('langref', t)

t = 'd:machine a d:Machine ; rdfs:label "builder-02" ; d:cpus 16 ; d:memoryGB 64 ; d:cpuUsed 11.5 ; d:memoryUsedGB 41 ; d:live true ; d:lastSeen "2026-12-17T10:00:00Z"^^xsd:dateTime .\n'
for i in range(31): t += f'd:cpu{i} a d:Sample ; d:at "2026-12-17T09:{i*2:02d}:00Z"^^xsd:dateTime ; d:cpu {r.randint(40,150)/10} .\n' if i<30 else 'd:cpu30 a d:Sample ; d:at "2026-12-17T10:00:00Z"^^xsd:dateTime ; d:cpu 11.5 .\n'
N = ['engine tests','site build','lint','soak test','docs build','pack check','typecheck','benchmarks']; O=['Ada','Lin','release-agent','review-agent']
for i in range(40):
    st = 'running' if i<5 else 'queued' if i<8 else r.choice(['done','done','done','failed','stopped']); s = r.randint(0,48); du = r.randint(1,11)
    n=N[i%8]; started = '' if st=='queued' else f' ; d:started "2026-12-17T09:{s:02d}:00Z"^^xsd:dateTime ; d:minutes {60-s if st=="running" else du}' + ('' if st=='running' else f' ; d:ended "2026-12-17T09:{s+du:02d}:00Z"^^xsd:dateTime')
    t += f'd:job{i+1} a d:Job ; rdfs:label {q(n+" "+str(i+1))} ; d:owner {q(O[r.randint(0,3)])} ; d:state {q(st)} ; d:cpu {r.choice([1,2,2,4])} ; d:memoryGB {r.choice([1,2,4,8])} ; d:command {q("npm run "+n.replace(" ","-")+" -- --seed "+str(i))} ; d:output {q("> "+n+chr(10)+"collected 128 files"+chr(10)+("ok 412 passed" if st!="failed" else "FAIL test/order.test.ts: expected 3, got 4")+chr(10))} ; d:result {q(json.dumps({"job":i+1,"state":st,"tests":{"passed":412,"failed":1 if st=="failed" else 0},"artifacts":["report.html","timings.json"]}))}{started} .\n'
write('jobs', t)

C = 'Argentina Australia Austria Belgium Brazil Canada Chile Colombia Croatia Czechia Denmark Egypt Estonia Finland France Germany Ghana Greece Hungary Iceland India Indonesia Ireland Israel Italy Japan Kenya Latvia Lithuania Luxembourg Malaysia Mexico Morocco Netherlands Nigeria Norway Peru Philippines Poland Portugal Romania Singapore Slovakia Slovenia Spain Sweden Switzerland Thailand Turkey Ukraine Uruguay Vietnam'.split()
t = ''.join(f'd:country-{c.lower()} a d:Country ; rdfs:label {q(c)} .\n' for c in C)
t += ''.join(f'd:topic-{i} a d:Topic ; rdfs:label {q(x)} .\n' for i,x in enumerate(['Payroll','VAT','Year-end accounts','Grants','Hiring abroad','Invoicing','Audit']))
for i,(n,w,rq) in enumerate([('Certificate of incorporation','PDF, the one the registry issued',1),('Last year\'s accounts','PDF or spreadsheet',1),('Articles of association','PDF',1),('Shareholder list','Any format',0)]): t += f'd:paper{i+1} a d:Paper ; rdfs:label {q(n)} ; rdfs:comment {q(w)} ; d:required {"true" if rq else "false"} ; d:order {i+1} .\n'
for i,(n,p,fs) in enumerate([('Essential',90,['Year-end accounts','Email support']),('Standard',240,['Year-end accounts','Monthly bookkeeping','VAT returns','Email support']),('Complete',520,['Everything in Standard','Payroll','A named accountant','Calls whenever you need'])]): t += f'd:level{i+1} a d:ServiceLevel ; rdfs:label {q(n)} ; d:pricePerMonth {p} ; d:currency "EUR" ; d:order {i+1} ; d:includes {", ".join(map(q,fs))} .\n'
t += 'd:contact a d:Person ; rdfs:label "Sofia Lindqvist" ; d:role "Client lead" ; d:email "sofia@firm.example" ; d:online true .\n'
for i,(w,m) in enumerate([('Sofia Lindqvist','Welcome! I will look after your account. Ask me anything here.'),('You','Thanks. Do you need the accounts of both years?'),('Sofia Lindqvist','Only last year\'s. A draft is fine too.')]): t += f'd:message{i+1} a d:Message ; d:from {q(w)} ; d:text {q(m)} ; d:at "2026-12-16T14:{i*4:02d}:00Z"^^xsd:dateTime ; d:order {i+1} .\n'
write('intake', t)

# A status page (#731): its own generator, so that the data above stays as it was.
r = random.Random(11)
t = 'd:announcement a d:Announcement ; d:html ' + q('<div class="promo"><h2>New region: <em>Lisbon</em></h2><p>Lower latency for <strong>southern Europe</strong>, from 1 February.</p><ul><li>Same prices</li><li>Move a project in one click</li></ul><a href="https://example.org/lisbon">Read more</a></div>') + ' .\n'
W = {'ok': 'No problems', 'degraded': 'Slower than usual', 'down': 'Not available for a while'}
for i, (n, st, up) in enumerate([('Website', 'ok', 99.98), ('API', 'degraded', 99.71), ('Builds', 'ok', 99.9), ('Databases', 'ok', 99.99), ('File storage', 'down', 98.6), ('Email', 'ok', 99.95)]):
    t += f'd:service{i+1} a d:Service ; rdfs:label {q(n)} ; d:state {q(st)} ; d:uptime {up} ; d:order {i+1} .\n'
    for k in range(30):
        day = st if k == 29 else r.choice(['ok'] * 12 + ['degraded', 'down'])
        t += f'd:service{i+1}-day{k+1} a d:Day ; d:service d:service{i+1} ; d:date "2026-12-{k+1:02d}"^^xsd:date ; d:state {q(day)} ; d:note {q(W[day])} ; d:order {k+1} .\n'
I = [('File storage is not available', 5, '2026-12-30T07:40:00Z', None, None), ('API answers slowly', 2, '2026-12-30T06:10:00Z', None, None), ('Builds were queued for long', 3, '2026-12-19T13:00:00Z', 95, 4), ('Databases in one region restarted', 4, '2026-12-08T22:15:00Z', 12, 5), ('Email was delayed', 6, '2026-12-03T09:30:00Z', 240, 2)]
U = ['We are looking into it.', 'We found the cause.', 'A fix is being rolled out.', 'It is resolved.']
for i, (n, sv, a, m, stars) in enumerate(I):
    t += f'd:incident{i+1} a d:Incident ; rdfs:label {q(n)} ; d:service d:service{sv} ; d:started "{a}"^^xsd:dateTime ; d:order {len(I)-i}' + (f' ; d:minutes {m} ; d:satisfaction {stars}' if m else '') + ' .\n'
    for k, u in enumerate(U if m else U[:2]): t += f'd:incident{i+1}-update{k+1} a d:Update ; d:incident d:incident{i+1} ; rdfs:label {q(u)} ; d:afterMinutes {k*11} ; d:order {k+1} .\n'
write('status', t)
# The same data, for the app that has HTML of its own already (seeds/legacy).
write('legacy', t)
write('styled', t)
