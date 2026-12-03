# NSW Departures (unofficial)

Les **prochains départs** (trains, métro, tramway, bus, ferries) à quatre
arrêts de Nouvelle-Galles du Sud au plus, et les **alertes de service** en
cours, dans Gladys. Données : Transport for NSW, Open Data Hub, sous licence
Creative Commons Attribution 4.0.

Cette intégration n'est pas officielle : elle n'a aucun lien avec Transport
for NSW, qui ne l'approuve pas, et elle n'est pas une source officielle.
Vérifiez sur transportnsw.info ou à l'arrêt avant de partir. Elle n'a
**jamais été testée avec une vraie clé** ni sur une vraie installation de
Gladys par son auteur : les réponses du Trip Planner ont été simulées d'après
sa documentation officielle (fichier Swagger du 2025-10-02, page API Basics).

## Démarrer

1. **Créez la clé d'API gratuite** : inscrivez-vous sur
   l'[Open Data Hub](https://opendata.transport.nsw.gov.au/), cliquez sur
   l'icône de votre profil, puis **API Tokens**, tapez un nom et **Create API
   token** ([guide](https://opendata.transport.nsw.gov.au/developers/userguide)).
   Copiez la clé tout de suite : le hub ne la montre qu'une fois. Tapez la clé
   seule (si vous la collez précédée de `apikey `, ce mot est retiré).
2. **Trouvez les identifiants d'arrêt.** Une gare (ex. 200060 pour Central
   Station : tous les quais), un quai, un arrêt de bus ou de ferry a un numéro
   dans le Trip Planner : le `stop_id` des horaires GTFS de Transport for NSW,
   ou le numéro des pages d'arrêt de transportnsw.info.
3. **Installez l'intégration**, tapez la clé et les identifiants dans sa
   configuration, et enregistrez. Ouvrez l'onglet **Découverte** et appuyez
   sur **Ajouter** pour chaque arrêt. Son nom devient celui du Trip Planner
   (« Central Station (départs) ») après la première lecture, sauf si vous en
   avez tapé un.

**Un appareil par arrêt.** Un appareil appartient à un emplacement et à son
identifiant : si vous tapez un autre identifiant dans un emplacement,
l'intégration propose un nouvel appareil ; l'ancien n'est plus mis à jour et
garde ses dernières valeurs (la page de configuration le cite sous « Plus mis
à jour » : supprimez-le dans Gladys). Changer le filtre de lignes garde
l'appareil.

## Ce que montre chaque appareil

| Fonction         | Type     | Contenu                                                                                                                                    |
| ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Prochain départ  | texte    | « T1 → Hornsby dans 6 min (12:41, Platform 18, 2 min de retard) », « à l'approche » sous une minute, « horaire théorique » sans temps réel |
| Départ suivant   | texte    | la même chose pour le suivant                                                                                                              |
| Départs (30 min) | compteur | pour les scènes, ex. « supérieur à 0 »                                                                                                     |
| Départs          | texte    | « 12:35 · T1 → Hornsby 6, 14 min · T9 → Gordon 11 min »                                                                                    |
| Alertes en cours | compteur | les alertes que le Trip Planner donne pour l'arrêt aujourd'hui                                                                             |
| Alerte           | texte    | la première alerte (priorité la plus haute, puis la plus récente) et combien d'autres                                                      |

Les heures sont celles de Sydney. Chaque lecture publie toutes les valeurs :
un départ disparu devient « Aucun départ suivant (lu à 12:36) », jamais un
nombre laissé en place. Une lecture en échec ou illisible ne publie **rien**
(pas de 0) : la page de configuration dit pourquoi et depuis quand. Un départ
marqué annulé est écarté. Le filtre de lignes ne garde que les lignes listées,
telles qu'affichées (T1, 333, F1…).

L'identifiant est vérifié dans la réponse : les départs ne sont publiés que
si le Trip Planner nomme cet identifiant (comme arrêt, parent du quai ou dans
ses propriétés). S'il nomme seulement d'autres arrêts, l'identifiant est dit
inconnu et redemandé 30 minutes plus tard ; s'il n'en nomme aucun et qu'il n'y
a aucun départ, rien n'est publié tant que l'identifiant n'a pas été confirmé
une fois.

Le déclencheur de scène **Nouvelle alerte de service à un arrêt** se déclenche
une fois pour une alerte vue pour la première fois à un arrêt suivi, si elle
a commencé dans les dernières 24 heures (la première lecture apprend seulement
les alertes déjà là). Vous pouvez garder seulement les alertes de priorité
haute (« high » ou « veryHigh »), ou les autres.

## Requêtes et quotas

- Une requête par arrêt et par lecture pour les départs ; les alertes toutes
  les 5 minutes, une requête par arrêt. Les deux portent la clé et sont
  comptées. Une requête à la fois, 1 s d'écart au moins (le hub en permet 5
  par seconde).
- L'offre « Bronze » par défaut du hub accorde **60 000 requêtes par jour**
  par clé, toutes API confondues (page API Basics, lue le 2026-12-03).
  L'intégration tient son propre **budget quotidien** (10 000 par défaut, de
  500 à 60 000), compté par date de Sydney et écrit dans `/data` avant chaque
  requête : un redémarrage garde le compte. Si les lectures prévues dépassaient
  90 % du budget (80 % pour les départs, 20 % pour les alertes), les
  intervalles sont allongés, et la page de configuration le dit. Avec 4 arrêts
  et 10 000 requêtes, les valeurs par défaut tiennent (60 s, 5 min).
- Une lecture ne vient jamais plus tôt que l'intervalle : ni un redémarrage,
  ni une reconnexion, ni l'enregistrement d'une configuration inchangée, ni la
  Découverte (si `/data` ne dit pas l'heure de la dernière lecture, la
  première attend 30 s après le démarrage).
- « Account Over Rate Limit » ou HTTP 429 : la clé est mise en pause (2
  minutes, doublées jusqu'à 6 heures, `Retry-After` respecté). « Account Over
  Quota Limit » : la clé est mise en pause jusqu'à 00 h 05 le lendemain à
  Sydney, mais de 1 à 3 heures seulement (l'heure de la remise à zéro est une hypothèse :
  le hub est interrogé de nouveau après 3 heures au plus). Une erreur serveur met en pause le service qui
  l'a reçue (1 minute, doublée jusqu'à 6 heures). Les pauses sont gardées dans
  `/data`.

## La clé

La clé est gardée par Gladys dans sa base, jamais réaffichée, et envoyée
seulement à Transport for NSW, dans l'en-tête `Authorization` (jamais dans
une URL). Elle n'apparaît ni dans les journaux, ni dans le statut, ni dans
`/data`.

Quand les départs répondent HTTP 401 avec « The calling application is
unauthenticated », la clé est **refusée** : plus rien n'est envoyé avec elle
(ni départs ni alertes) tant que vous ne tapez pas une autre clé, ou que le
bouton **Voir la dernière lecture / réessayer la clé** n'envoie pas avec elle
une requête qui réussit (30 s au moins après la précédente). `/data` garde
deux empreintes salées de 8 bits de la clé refusée, jamais la clé : une autre
clé est essayée (après un redémarrage, sauf si ses deux empreintes coïncident
aussi : 1 clé sur 65 536). Tout autre 401 ou 403 (le hub s'en sert aussi quand
une limite est dépassée), et tout 401 ou 403 des alertes, n'est jamais un
refus : les départs se mettent en pause, les alertes s'espacent (5 minutes,
doublées jusqu'à 1 heure).

## Horloge et fuseau

Les réponses ne servent que si leur en-tête `Date` est à moins de 5 minutes
de l'horloge de la machine de Gladys : réglez son horloge (NTP) si le statut
dit qu'elle diffère. Le jour du quota et le filtre des alertes suivent la date
de Sydney.

## Limites

- Lecture seule : rien d'autre que des lectures n'est envoyé.
- Les départs d'un arrêt sont ceux que le Trip Planner donne pour
  « maintenant » (`departure_mon`) ; les alertes celles de `add_info` pour
  l'arrêt et le jour.
- Le jour du quota du hub est supposé commencer à minuit à Sydney (non
  documenté).

## Licence et attribution

Données : Transport for NSW (Open Data Hub), sous licence Creative Commons
Attribution 4.0 et conditions de l'Open Data Hub : attribuées à Transport for
NSW, sans logo de Transport for NSW, sans rien qui suggère un statut officiel
ou une approbation.
