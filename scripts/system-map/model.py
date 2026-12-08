# System-wide schematic: station positions, label sides, routes, bends.
# Coordinates keep the preview's downtown (Metro Center at 500,330); the suburbs are
# compressed to roughly the proportions of WMATA's own system map.
import math
# code: (label, x, y, side)   side: E W N S NE NW SE SW (label position)
ST = {
 # Red
 'A15':('SHADY GROVE',-25,-195,'E'),'A14':('ROCKVILLE',10,-160,'E'),'A13':('TWINBROOK',45,-125,'E'),
 'A12':('NORTH BETHESDA',80,-90,'E'),'A11':('GROSVENOR–STRATHMORE',115,-55,'E'),'A10':('MEDICAL CENTER',150,-20,'E'),
 'A09':('BETHESDA',185,15,'E'),'A08':('FRIENDSHIP HEIGHTS',220,50,'E'),'A07':('TENLEYTOWN–AU',255,85,'E'),
 'A06':('VAN NESS–UDC',290,120,'E'),'A05':('CLEVELAND PARK',325,155,'E'),'A04':('WOODLEY PARK',360,190,'W'),
 'A03':('DUPONT CIRCLE',395,225,'W'),'A02':('FARRAGUT NORTH',430,260,'W'),'A01':('METRO\nCENTER',500,330,'NE'),
 'B01':('GALLERY PLACE',600,330,'NE'),'B02':('JUDICIARY SQ',680,330,'S'),'B03':('UNION STATION',760,330,'SE'),
 'B35':('NOMA–GALLAUDET U',810,280,'E'),'B04':('RHODE ISLAND AVE',810,200,'E'),'B05':('BROOKLAND–CUA',810,120,'E'),
 'B06':('FORT TOTTEN',810,40,'SE'),'B07':('TAKOMA',810,-15,'W'),'B08':('SILVER SPRING',810,-70,'W'),
 'B09':('FOREST GLEN',810,-125,'W'),'B10':('WHEATON',810,-180,'W'),'B11':('GLENMONT',810,-235,'W'),
 # Orange / Silver / Blue trunk
 'K08':('VIENNA',-315,330,'W'),'K07':('DUNN LORING',-240,330,'N'),'K06':('WEST FALLS\nCHURCH',-165,330,'S'),
 'K05':('EAST FALLS\nCHURCH',-90,330,'S'),'K04':('BALLSTON–MU',-30,330,'N'),'K03':('VIRGINIA SQ–GMU',25,330,'S'),
 'K02':('CLARENDON',80,330,'N'),'K01':('COURT HOUSE',135,330,'S'),'C05':('ROSSLYN',190,330,'N'),
 'C04':('FOGGY BOTTOM',290,330,'N'),'C03':('FARRAGUT WEST',360,330,'S'),'C02':('MCPHERSON SQ',430,330,'NW'),
 'D01':('FEDERAL TRIANGLE',525,395,'W'),'D02':('SMITHSONIAN',560,430,'W'),'D03':('L’ENFANT\nPLAZA',600,470,'NE'),
 'D04':('FEDERAL CTR SW',670,470,'S'),'D05':('CAPITOL SOUTH',740,470,'N'),'D06':('EASTERN MARKET',810,470,'S'),
 'D07':('POTOMAC AVE',880,470,'N'),'D08':('STADIUM–\nARMORY',950,470,'S'),
 'D09':('MINNESOTA AVE',990,430,'E'),'D10':('DEANWOOD',1030,390,'E'),'D11':('CHEVERLY',1070,350,'E'),
 'D12':('LANDOVER',1110,310,'E'),'D13':('NEW CARROLLTON',1150,270,'E'),
 'G01':('BENNING\nROAD',1010,470,'S'),'G02':('CAPITOL HEIGHTS',1060,470,'N'),'G03':('ADDISON ROAD',1100,510,'E'),
 'G04':('MORGAN BLVD',1140,550,'E'),'G05':('DOWNTOWN LARGO',1180,590,'E'),
 # Silver west
 'N01':('MCLEAN',-125,295,'E'),'N02':('TYSONS',-160,260,'E'),'N03':('GREENSBORO',-195,225,'E'),
 'N04':('SPRING HILL',-230,190,'E'),'N06':('WIEHLE–RESTON EAST',-265,155,'E'),'N07':('RESTON TOWN CENTER',-300,120,'E'),
 'N08':('HERNDON',-335,85,'E'),'N09':('INNOVATION CENTER',-370,50,'E'),'N10':('DULLES AIRPORT',-405,15,'E'),
 'N11':('LOUDOUN GATEWAY',-440,-20,'E'),'N12':('ASHBURN',-475,-55,'E'),
 # Blue / Yellow south
 'C06':('ARLINGTON CEMETERY',190,420,'W'),'C07':('PENTAGON',330,560,'SW'),'C08':('PENTAGON CITY',330,610,'W'),
 'C09':('CRYSTAL CITY',330,660,'W'),'C10':('NATIONAL AIRPORT',330,710,'W'),'C11':('POTOMAC YARD',330,760,'W'),
 'C12':('BRADDOCK ROAD',330,810,'W'),'C13':('KING ST–OLD TOWN',330,860,'E'),'J02':('VAN DORN STREET',290,900,'W'),
 'J03':('FRANCONIA–SPRINGFIELD',250,940,'W'),'C14':('EISENHOWER AVE',330,910,'E'),'C15':('HUNTINGTON',330,960,'E'),
 # Green / Yellow
 'F04':('WATERFRONT',600,525,'E'),'F05':('NAVY YARD–BALLPARK',600,575,'E'),'F06':('ANACOSTIA',600,650,'E'),
 'F07':('CONGRESS HEIGHTS',635,685,'E'),'F08':('SOUTHERN AVE',670,720,'E'),'F09':('NAYLOR ROAD',705,755,'E'),
 'F10':('SUITLAND',740,790,'E'),'F11':('BRANCH AVE',775,825,'E'),
 'F02':('ARCHIVES',600,400,'E'),'E01':('MT VERNON SQ',600,270,'W'),'E02':('SHAW–HOWARD U',600,220,'W'),
 'E03':('U STREET',600,170,'W'),'E04':('COLUMBIA HEIGHTS',600,120,'W'),'E05':('GEORGIA AVE–PETWORTH',600,70,'W'),
 'E07':('WEST HYATTSVILLE',850,0,'E'),'E08':('HYATTSVILLE CROSSING',890,-40,'E'),'E09':('COLLEGE PARK',930,-80,'E'),
 'E10':('GREENBELT',970,-120,'E'),
}
ALIAS = {'C01':'A01','F01':'B01','F03':'D03','E06':'B06'}   # second platform code at transfer stations
TRUNK = ['C05','C04','C03','C02','C01','D01','D02','D03','D04','D05','D06','D07','D08']
VA = ['K05','K04','K03','K02','K01']
ROUTES = {   # direction-0 order, matching WMATA GTFS direction_id 0
 'RD':['A15','A14','A13','A12','A11','A10','A09','A08','A07','A06','A05','A04','A03','A02','A01','B01','B02','B03','B35','B04','B05','B06','B07','B08','B09','B10','B11'],
 'OR':['K08','K07','K06']+VA+TRUNK+['D09','D10','D11','D12','D13'],
 'SV_G':['N12','N11','N10','N09','N08','N07','N06','N04','N03','N02','N01']+VA+TRUNK+['G01','G02','G03','G04','G05'],
 'SV_D':['N12','N11','N10','N09','N08','N07','N06','N04','N03','N02','N01']+VA+TRUNK+['D09','D10','D11','D12','D13'],
 'BL':['J03','J02','C13','C12','C11','C10','C09','C08','C07','C06']+TRUNK+['G01','G02','G03','G04','G05'],
 'YL':['C15','C14','C13','C12','C11','C10','C09','C08','C07','F03','F02','F01','E01','E02','E03','E04','E05','E06','E07','E08','E09','E10'],
 'GR':['F11','F10','F09','F08','F07','F06','F05','F04','F03','F02','F01','E01','E02','E03','E04','E05','E06','E07','E08','E09','E10'],
}
LINE_OF = {'RD':'RD','OR':'OR','SV_G':'SV','SV_D':'SV','BL':'BL','YL':'YL','GR':'GR'}
# Bend points between two stations (unordered pair of map station ids).
BENDS = {
 ('A01','D01'):[(500,370)], ('D03','C07'):[(510,560)], ('E05','B06'):[(630,40)],
}
RANK = ['OR','SV','BL','YL','GR','RD']   # left-to-right order on shared track (facing direction 0)
PITCH = 7
def mid(c): return ALIAS.get(c,c)
def P(c): s=ST[mid(c)]; return (s[1],s[2])
# Hand-placed labels in the dense downtown core: (x, baseline y, anchor)
LABEL_AT = {'C02':(424,310,'end'), 'D01':(505,405,'end'), 'D02':(544,442,'end'), 'D03':(616,436,'start')}

# ── Backdrop names (the shapes come from geo.json via geo.py). ──
# (text, x, y): centred.
PLACES = [('WASHINGTON',705,140),('DC',705,158),('MARYLAND',1000,80),('MARYLAND',1000,800),
          ('VIRGINIA',-60,620),('VIRGINIA',-392,203)]
# (text, x, y, angle): centred on the river.
WATER = [('POTOMAC RIVER',440,725,-81.7),('ANACOSTIA RIVER',860,540,-21.8)]
PLACE_SIZE = 13; PLACE_TRACK = 3
# Extra warp pins (not stations): points on the Potomac, pinned midway between
# the Silver and Red lines so the river can't drift across either one.
# ((lat, lon), (x, y))
GEO_PINS = [((38.929,-77.117),(60,185)),     # Chain Bridge
            ((38.998,-77.253),(-180,-55)),   # Great Falls
            ((39.075,-77.460),(-420,-295))]  # north of Ashburn
