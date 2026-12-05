import json
from playwright.sync_api import sync_playwright
H={"access-control-allow-origin":"*","access-control-allow-headers":"*","access-control-allow-methods":"*","content-type":"application/json"}
def handle(route,request):
    if request.method=="OPTIONS": return route.fulfill(status=204,headers=H)
    route.fulfill(status=200,headers=H,body=json.dumps({"avis":[],"realisations":[],"items":[]}))
res=[]
def check(n,c): res.append(bool(c)); print(("PASS " if c else "FAIL ")+n)
def vis(pg): return pg.evaluate("(()=>{const v=document.querySelector('.route-view');if(!v)return null;return {phase:v.dataset.phase,op:parseFloat(getComputedStyle(v).opacity)}})()")
with sync_playwright() as p:
    b=p.chromium.launch()
    pg=b.new_page(viewport={"width":1440,"height":900}); errs=[]
    pg.on("pageerror",lambda e: errs.append(str(e)[:120])); pg.on("console",lambda m: errs.append(m.text[:120]) if m.type=="error" else None)
    pg.route("https://api.test/**",handle)
    pg.goto("http://localhost:4173/#/home"); pg.wait_for_timeout(1500)
    nav=pg.locator("nav ul").first
    def pill_ok(label):
        r=pg.evaluate("""(label)=>{const ul=document.querySelector('nav ul');const pill=ul.querySelector('span[aria-hidden]');
          const btn=[...ul.querySelectorAll('button')].find(b=>b.textContent.trim()===label);
          const pr=pill.getBoundingClientRect(), br=btn.getBoundingClientRect();
          return {dx:Math.abs(pr.left-br.left),dw:Math.abs(pr.width-br.width),op:getComputedStyle(pill).opacity}}""",label)
        return r["dx"]<2 and r["dw"]<2 and float(r["op"])>0.9
    check("pilule alignée sur « Home » au chargement", pill_ok("Home"))
    # navigation Services : transition puis page visible
    pg.get_by_role("button",name="Services",exact=True).click(); pg.wait_for_timeout(60)
    mid=vis(pg); pg.wait_for_timeout(1300)
    end=vis(pg)
    check("transition : la page sort puis la nouvelle s'affiche (phase out vue, puis in, opaque)", mid and mid["phase"]=="out" and end["phase"]=="in" and end["op"]>0.99)
    check("contenu Services réellement affiché", pg.get_by_role("heading",name="Services").count()>=1)
    check("pilule alignée sur « Services » après glissement", pill_ok("Services"))
    # navigation rapide A->B->A
    pg.get_by_role("button",name="Pricing",exact=True).click(); pg.wait_for_timeout(60)
    pg.get_by_role("button",name="Services",exact=True).click(); pg.wait_for_timeout(1300)
    v=vis(pg); check("navigation rapide Pricing→Services : page visible, pas bloquée en sortie", v["phase"]=="in" and v["op"]>0.99 and pg.get_by_role("heading",name="Services").count()>=1)
    # enchaînement de 6 pages rapides
    for t in ["Our Work","Our Process","Pricing","Reviews","Contact","Home"]:
        pg.get_by_role("button",name=t,exact=True).click(); pg.wait_for_timeout(120)
    pg.wait_for_timeout(1500); v=vis(pg)
    check("6 clics rapides : atterrit sur Home, visible", v["phase"]=="in" and v["op"]>0.99 and "home" in pg.url and pill_ok("Home"))
    # retour navigateur
    pg.go_back(); pg.wait_for_timeout(1300); check("bouton Précédent du navigateur : page de contact visible", "contact" in pg.url and vis(pg)["op"]>0.99)
    # page hors menu (login) : pilule masquée
    pg.goto("http://localhost:4173/#/login"); pg.wait_for_timeout(1200)
    op=pg.evaluate("getComputedStyle(document.querySelector('nav ul span[aria-hidden]')).opacity")
    check("page hors menu (connexion) : pilule masquée", float(op)<0.05)
    # aucun reflet résiduel : plus de pseudo-éléments décoratifs ni de filtre SVG de réfraction
    r=pg.evaluate("""(()=>{const e=document.querySelector('.liquid-glass');const a=getComputedStyle(e,'::after').display,b=getComputedStyle(e,'::before').display;
      return {a,b,lg:document.documentElement.dataset.lg,filt:getComputedStyle(e).backdropFilter}})()""")
    check(f"verre : sans pseudo-éléments de reflet, mode plat ({r})", r["a"]=="none" and r["b"]=="none" and r["lg"]=="flat" and "url(" not in r["filt"])
    pg.close()
    # mouvement réduit
    ctx=b.new_context(viewport={"width":1440,"height":900},reduced_motion="reduce"); pg=ctx.new_page(); pg.route("https://api.test/**",handle)
    pg.goto("http://localhost:4173/#/home"); pg.wait_for_timeout(800)
    pg.get_by_role("button",name="Pricing",exact=True).click(); pg.wait_for_timeout(500); v=vis(pg)
    check("mouvement réduit : page affichée sans attente", v["phase"]=="in" and v["op"]>0.99 and "pricing" in pg.url)
    ctx.close()
    # mobile : menu + navigation
    pg=b.new_page(viewport={"width":390,"height":800}); pg.route("https://api.test/**",handle)
    pg.goto("http://localhost:4173/#/home"); pg.wait_for_timeout(1200)
    pg.get_by_role("button",name=__import__("re").compile("menu",__import__("re").I)).first.click(); pg.wait_for_timeout(500)
    pg.get_by_role("button",name="Services",exact=True).last.click(); pg.wait_for_timeout(1300)
    check("mobile : menu ouvert puis navigation vers Services", "services" in pg.url and vis(pg)["op"]>0.99)
    pg.screenshot(path="/tmp/shots1/mobile-services.png")
    pg.close()
    print("erreurs console/page:",errs[:5]); print(sum(res),"/",len(res)); b.close()
