# Comparaison de gwr.js (la page) avec GWmodel, sur les EPCI
# x = EDI, y = PM2,5, valeurs brutes, noyau bicarré adaptatif, sans pondération par la population
# Coordonnées en km (Lambert 93), donc distances euclidiennes

library(GWmodel)
library(sf)

d <- read.csv("gwr_js_epci.csv")
pts <- st_as_sf(d, coords = c("cx", "cy"))

# 1. Même largeur de bande que la page (16 voisins)
m <- gwr.basic(y ~ x, data = pts, bw = 16, kernel = "bisquare", adaptive = TRUE, longlat = FALSE)

b_r <- m$SDF$x
a_r <- m$SDF$Intercept
t_r <- m$SDF$x_TV

# écart maximal entre les deux calculs
max(abs(b_r - d$b_js))
max(abs(a_r - d$a_js))
max(abs(t_r - d$t_js))
cor(b_r, d$b_js)
plot(d$b_js, b_r); abline(0, 1, col = "red")

# Diagnostics globaux. La page donne AICc = -7,30, RSS = 29,21,
# nombre effectif de paramètres = 498,5 et degrés de liberté résiduels = 733,5
m$GW.diagnostic$AICc
m$GW.diagnostic$RSS.gw
m$GW.diagnostic$enp
m$GW.diagnostic$edf

# 2. Largeur de bande optimale selon GWmodel (la page trouve 16)
bw.gwr(y ~ x, data = pts, approach = "AICc", kernel = "bisquare", adaptive = TRUE, longlat = FALSE)
