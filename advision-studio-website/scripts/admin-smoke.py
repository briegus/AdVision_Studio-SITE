import json
from playwright.sync_api import sync_playwright
H={"access-control-allow-origin":"*","access-control-allow-headers":"*","access-control-allow-methods":"*","content-type":"application/json"}
def mk(mode):
    def handle(route, request):
        path=request.url.split("api.test",1)[1]
        if request.method=="OPTIONS": return route.fulfill(status=204,headers=H)
        def ok(b,st=200): route.fulfill(status=st,headers=H,body=json.dumps(b))
        if "/auth/login" in path: return ok({"token":"tok","expiresIn":3600000,"mustSetup2fa": mode=="lock"})
        if "/auth/sessions" in path: return ok({"sessions":[]})
        if "/auth/session" in path:
            if mode=="stale": return ok({"error":"Non authentifié."},401)
            return ok({"mustSetup2fa": mode=="lock","user":"admin"})
        if "/auth/2fa" in path: return ok({"enabled":False,"recoveryLeft":0,"required":mode=="lock"})
        if "/auth/sessions" in path: return ok({"sessions":[]})
        if "rgpd/policy" in path: return ok({"retentionMonths":24,"verificationCodes":"","sessionsClients":"","sessionsAdmin":""})
        if path.startswith("/api/demandes"): return ok({"demandes":[]})
        if path.startswith("/api/avis"): return ok({"avis":[]})
        if path.startswith("/api/studio/channels") and mode=="crash": return ok({"channels":[],"forums":[],"roles":[]})
        if path.startswith("/api/realisations"): return ok([])
        return ok({"demandes":[],"avis":[],"absences":[],"items":[],"sessions":[]})
    return handle
def login(pg,mode):
    pg.route("https://api.test/**",mk(mode)); pg.goto("http://localhost:4173/#/admin"); pg.wait_for_timeout(800)
    pg.fill("input[type=password]","x"); pg.click("button[type=submit]"); pg.wait_for_timeout(1200)
res=[]
def check(name,cond): res.append((name,bool(cond))); print(("PASS " if cond else "FAIL ")+name)
with sync_playwright() as p:
    br=p.chromium.launch()
    # 1. plantage d'un onglet : la barre d'onglets reste utilisable
    pg=br.new_page(viewport={"width":1366,"height":800}); login(pg,"crash")
    pg.get_by_role("button",name="Salons",exact=True).click(); pg.wait_for_timeout(700)
    check("onglet Salons défaillant : message local affiché", pg.get_by_text("Cet onglet n'a pas pu s'afficher").count()==1)
    check("onglet Salons défaillant : écran d'erreur global ABSENT", pg.get_by_text("Un souci est survenu").count()==0)
    pg.get_by_role("button",name="Avis",exact=True).click(); pg.wait_for_timeout(500)
    check("après plantage, l'onglet Avis est cliquable et s'affiche", pg.get_by_text("Aucun avis en attente").count()==1 and pg.get_by_text("Cet onglet n'a pas pu s'afficher").count()==0)
    pg.get_by_role("button",name="Salons",exact=True).click(); pg.wait_for_timeout(300)
    pg.get_by_role("button",name="Réessayer",exact=True).click(); pg.wait_for_timeout(500)
    check("bouton Réessayer cliquable (pas de navigation vers l'accueil)", "admin" in pg.url)
    pg.close()
    # 2. 2FA obligatoire non activée : bandeau + onglets verrouillés + onglet Accès utilisable
    pg=br.new_page(viewport={"width":1366,"height":800}); login(pg,"lock")
    check("2FA obligatoire : bandeau explicatif visible", pg.get_by_text("les autres onglets sont verrouillés").count()==1)
    check("2FA obligatoire : onglet Avis désactivé", pg.get_by_role("button",name="Avis",exact=True).is_disabled())
    check("2FA obligatoire : onglet Accès et données actif", not pg.get_by_role("button",name="Accès et données",exact=True).is_disabled())
    check("2FA obligatoire : bouton d'activation présent", pg.get_by_role("button",name="Activer la double authentification").count()==1)
    pg.close()
    # 3. session périmée côté serveur : retour immédiat à la connexion
    pg=br.new_page(viewport={"width":1366,"height":800}); login(pg,"stale"); pg.wait_for_timeout(800)
    check("session périmée : retour au formulaire de connexion", pg.locator("input[type=password]").count()==1)
    pg.close()
    # 4. parcours normal sur mobile
    pg=br.new_page(viewport={"width":390,"height":780}); login(pg,"ok")
    for t in ["Réalisations","Avis","Absences","Catalogue","Prestations","Projets","Réglages"]:
        pg.get_by_role("button",name=t,exact=True).click(timeout=3000); pg.wait_for_timeout(300)
    check("parcours normal mobile : 7 onglets cliqués sans erreur", pg.get_by_text("Un souci est survenu").count()==0)
    pg.close(); br.close()
print(sum(1 for _,o in res if o),"/",len(res),"OK")
