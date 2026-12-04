/**
 * Magnifier's US market codes (its REL "market_code" values, OMNIS7.FLOCAL: "DET", "DALL"...) to global market ids
 * (reference.global_market, which 360 and the entitlement database's Market dimension share), for the entitlement
 * writer's Market rules (Scott, 3 December 2026: "map Magnifier market codes to market ids too").
 *
 * Read once on 3 December 2026: FLOCAL's 209 US local markets (LTYPE 'A'), matched to global_market's active US
 * local markets by first city and state, then checked by hand (Portland OR/ME, Columbus OH/GA/MS, Springfield
 * MO/MA/IL, Rochester NY/MN...). FLOCAL names Tri-Cities "TN/VA", so it was set by hand. Magnifier's markets
 * rarely change; a code not here is reported, not guessed.
 */
export const MAGNIFIER_MARKET_ID: Readonly<Record<string, number>> = {
  ABIL: 215, // Abilene-Sweetwater
  ALB: 1, // Albany-Schenectady-Troy
  ALBQ: 2, // Albuquerque-Santa Fe
  ALEX: 133, // Alexandria, LA
  ALGA: 207, // Albany, GA
  ALPE: 205, // Alpena
  AMAR: 204, // Amarillo
  ANCH: 200, // Anchorage
  ATLA: 4, // Atlanta
  AUGU: 135, // Augusta-Aiken
  AUST: 80, // Austin
  BAKE: 123, // Bakersfield
  BALT: 5, // Baltimore
  BANG: 196, // Bangor
  BATR: 83, // Baton Rouge
  BEAU: 109, // Beaumont-Port Arthur
  BEND: 194, // Bend, OR
  BILL: 191, // Billings
  BILO: 113, // Biloxi-Gulfport
  BING: 187, // Binghamton
  BIRM: 7, // Birmingham (Anniston and Tuscaloosa)
  BISM: 176, // Minot-Bismarck-Dickinson (Williston)
  BLBE: 180, // Bluefield-Beckley-Oak Hill
  BOIS: 118, // Boise
  BOST: 8, // Boston (Manchester)
  BOWL: 179, // Bowling Green
  BUBO: 172, // Butte-Bozeman
  BUFF: 9, // Buffalo
  BURL: 84, // Burlington-Plattsburgh
  CASP: 166, // Casper-Riverton
  CEDA: 85, // Cedar Rapids-Waterloo-Iowa City & Dubuque
  CHAR: 138, // Charleston, SC
  CHAT: 87, // Chattanooga
  CHHU: 12, // Charleston-Huntington
  CHIC: 14, // Chicago
  CHRE: 164, // Chico-Redding
  CHRL: 13, // Charlotte
  CHVA: 165, // Charlottesville
  CINC: 15, // Cincinnati
  CLEV: 16, // Cleveland-Akron (Canton)
  CLGA: 147, // Columbus, GA (Opelika, AL)
  CLMB: 89, // Columbia, SC
  CLWE: 153, // Clarksburg-Weston
  COJC: 151, // Columbia-Jefferson City
  COLM: 17, // Columbus, OH
  CORP: 124, // Corpus Christi
  CSPR: 88, // Colorado Springs-Pueblo
  CTMS: 130, // Columbus-Tupelo-West Point-Houston
  DALL: 18, // Dallas-Ft. Worth
  DAVE: 90, // Davenport-Rock Island-Moline
  DAYT: 19, // Dayton
  DENV: 20, // Denver
  DES: 21, // Des Moines-Ames
  DET: 22, // Detroit
  DOTH: 146, // Dothan
  DULU: 145, // Duluth-Superior
  ELMI: 144, // Elmira (Corning)
  ELP: 91, // El Paso (Las Cruces)
  ERIE: 140, // Erie
  EUG: 119, // Eugene
  EURE: 141, // Eureka
  EVEL: 92, // Evansville
  FAIR: 142, // Fairbanks
  FARG: 143, // Fargo-Valley City
  FLIN: 23, // Flint-Saginaw-Bay City
  FORT: 93, // Ft. Myers-Naples
  FRES: 25, // Fresno-Visalia
  FSMI: 114, // Fort Smith-Fayetteville-Springdale-Rogers
  FTWA: 117, // Ft. Wayne
  GAIN: 116, // Gainesville
  GFMT: 150, // Great Falls
  GJMO: 149, // Grand Junction-Montrose
  GLEN: 148, // Glendive
  GRAN: 26, // Grand Rapids-Kalamazoo-Battle Creek
  GRBO: 28, // Greensboro-High Point-Winston Salem
  GRBY: 27, // Green Bay-Appleton
  GRMS: 152, // Greenwood-Greenville
  GRNV: 110, // Greenville-New Bern-Washington
  GRVL: 29, // Greenville-Spartanburg-Asheville-Anderson
  HALA: 155, // Hattiesburg-Laurel
  HARR: 30, // Harrisburg-Lancaster-Lebanon-York
  HART: 31, // Hartford & New Haven
  HELE: 156, // Helena
  HONO: 94, // Honolulu
  HOUS: 32, // Houston
  HRVA: 154, // Harrisonburg
  HUNT: 95, // Huntsville-Decatur (Florence)
  IDFP: 157, // Idaho Falls-Pocatello (Jackson)
  INDI: 33, // Indianapolis
  JAC: 96, // Jackson, MS
  JACK: 34, // Jacksonville
  JKTN: 158, // Jackson, TN
  JOHN: 97, // Johnstown-Altoona-State College
  JONE: 159, // Jonesboro
  JOPI: 160, // Joplin-Pittsburg
  JUNE: 161, // Juneau
  KANS: 35, // Kansas City
  KNOX: 24, // Knoxville
  LACH: 134, // Lake Charles
  LAFA: 126, // Lafayette, LA
  LANS: 112, // Lansing
  LARE: 167, // Laredo
  LAX: 38, // Los Angeles
  LCEC: 162, // La Crosse-Eau Claire
  LEX: 79, // Lexington
  LFIN: 163, // Lafayette, IN
  LIHA: 169, // Lincoln & Hastings-Kearney
  LIMA: 168, // Lima
  LOUI: 39, // Louisville
  LROC: 37, // Little Rock-Pine Bluff
  LUBB: 170, // Lubbock
  LVEG: 81, // Las Vegas
  MACN: 171, // Macon
  MADI: 98, // Madison
  MANK: 131, // Mankato
  MARQ: 173, // Marquette
  MCAL: 115, // Harlingen-Weslaco-McAllen-Brownsville
  MEMP: 40, // Memphis
  MERI: 175, // Meridian
  MIAM: 41, // Miami-Ft. Lauderdale
  MILW: 42, // Milwaukee
  MIMT: 177, // Missoula
  MINN: 43, // Minneapolis-St. Paul
  MKFO: 174, // Medford-Klamath Falls
  MNTR: 127, // Monterey-Salinas
  MOBL: 75, // Mobile-Pensacola (Ft. Walton Beach)
  MOED: 178, // Monroe-El Dorado
  MONT: 122, // Montgomery-Selma
  MYRT: 136, // Myrtle Beach-Florence
  NASH: 44, // Nashville
  NEWO: 45, // New Orleans
  NORF: 47, // Norfolk-Portsmouth-Newport News
  NPLA: 181, // North Platte
  NYC: 46, // New York
  ODES: 182, // Odessa-Midland
  OKLC: 48, // Oklahoma City
  OMAH: 49, // Omaha
  ORLA: 3, // Orlando-Daytona Beach-Melbourne
  OTKI: 183, // Ottumwa-Kirksville
  PADH: 99, // Paducah-Cape Girardeau-Harrisburg
  PANA: 185, // Panama City
  PARK: 186, // Parkersburg
  PEOR: 121, // Peoria-Bloomington
  PHIL: 50, // Philadelphia
  PHOE: 51, // Phoenix (Prescott)
  PITT: 52, // Pittsburgh
  PORT: 54, // Portland, OR
  PRES: 188, // Presque Isle
  PROV: 55, // Providence-New Bedford
  PRTL: 53, // Portland-Auburn
  PSPR: 184, // Palm Springs
  QUIN: 189, // Quincy-Hannibal-Keokuk
  RALE: 6, // Raleigh-Durham (Fayetteville)
  RENO: 137, // Reno
  RICH: 56, // Richmond-Petersburg
  ROAN: 57, // Roanoke-Lynchburg
  ROCH: 58, // Rochester, NY
  ROCK: 193, // Rockford
  ROMN: 192, // Rochester-Mason City-Austin
  RPDC: 190, // Rapid City
  SACR: 59, // Sacramento-Stockton-Modesto
  SALI: 128, // Salisbury
  SALT: 60, // Salt Lake City
  SAND: 62, // San Diego
  SANF: 63, // San Francisco-Oakland-San Jose
  SANG: 195, // San Angelo
  SANT: 61, // San Antonio
  SAVA: 100, // Savannah
  SBEN: 102, // South Bend-Elkhart
  SCIA: 198, // Sioux City
  SEAT: 65, // Seattle-Tacoma
  SFLD: 108, // Springfield-Holyoke
  SHAD: 197, // Sherman-Ada
  SHRE: 101, // Shreveport
  SIOU: 199, // Sioux Falls (Mitchell)
  SNTB: 125, // Santa Barbara-Santa Maria-San Luis Obispo
  SPDC: 86, // Champaign & Springfield-Decatur
  SPOK: 82, // Spokane
  SPRI: 103, // Springfield, MO
  STJO: 201, // St. Joseph
  STLO: 68, // St. Louis
  SYR: 69, // Syracuse
  TALL: 202, // Tallahassee-Thomasville
  TAMP: 70, // Tampa-St. Petersburg (Sarasota)
  TEHA: 203, // Terre Haute
  TFID: 206, // Twin Falls
  TOLE: 71, // Toledo
  TOPE: 129, // Topeka
  TRAV: 139, // Traverse City-Cadillac
  TRIC: 104, // Tri-Cities, TN-VA
  TULS: 72, // Tulsa
  TUSC: 105, // Tucson (Sierra Vista)
  TYL: 111, // Tyler-Longview (Lufkin & Nacogdoches)
  UTIC: 208, // Utica
  VICT: 209, // Victoria
  WACO: 106, // Waco-Temple-Bryan
  WARH: 211, // Wausau-Rhinelander
  WASH: 73, // Washington, DC (Hagerstown)
  WATR: 210, // Watertown
  WHEE: 212, // Wheeling-Steubenville
  WICH: 74, // Wichita-Hutchinson Plus
  WILA: 213, // Wichita Falls & Lawton
  WILB: 64, // Wilkes Barre-Scranton-Hazleton
  WILM: 214, // Wilmington
  WPB: 36, // West Palm Beach-Ft. Pierce
  YAKI: 120, // Yakima-Pasco-Richland-Kennewick
  YOUN: 107, // Youngstown
  YUEL: 216, // Yuma-El Centro
  ZANE: 217, // Zanesville
}

/** Magnifier's national "markets" (rel.ts MARKET_LABEL): national data, which every account has with its country. */
export const MAGNIFIER_NATIONAL = new Set(['USA', 'NET', 'CAB', 'SYN', 'National (US)', 'Network', 'Cable', 'Syndication'])
