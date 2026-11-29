# Bollen online

Eén Node-server (WebSockets) die het spel met onze regels draait en de pagina zelf serveert.
Rooms leven in het geheugen: één instantie, geen database nodig.

## Lokaal draaien
    npm install
    npm start        # http://localhost:8080

## Online zetten

### Optie A: Fly.io (aanbevolen, ongeveer 2 tot 4 dollar per maand, regio Amsterdam)
    fly auth signup        # of fly auth login
    fly launch --copy-config --no-deploy   # kies een unieke app-naam, anders past fly.toml aan
    fly deploy
Je krijgt een link als https://jouw-app.fly.dev. Die stuur je naar vrienden.
Blijf op 1 machine (geen schaling), want rooms staan in het geheugen.

### Optie B: Render (gratis, maar slaapt na 15 minuten en wekken duurt ongeveer 1 minuut)
Zet deze map in een GitHub-repo, kies op render.com "New Web Service", Runtime "Docker", plan Free.
Een lopend potje blijft niet bestaan als de service herstart.

## Instellingen (optioneel)
- TURN_MS: tijd per beurt in ms (standaard 30000)
