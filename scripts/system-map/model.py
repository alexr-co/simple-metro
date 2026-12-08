# System-wide schematic: station positions, label sides, routes, bends.
# Coordinates keep the preview's downtown (Metro Center at 500,330).
import math
# code: (label, x, y, side)   side: E W N S NE NW SE SW (label position)
ST = {
 # Red
 'A15':('SHADY GROVE',-130,-650,'E'),'A14':('ROCKVILLE',-130,-580,'E'),'A13':('TWINBROOK',-130,-510,'E'),
 'A12':('NORTH BETHESDA',-130,-440,'E'),'A11':('GROSVENOR–STRATHMORE',-130,-370,'E'),'A10':('MEDICAL CENTER',-130,-300,'E'),
 'A09':('BETHESDA',-60,-230,'E'),'A08':('FRIENDSHIP HEIGHTS',10,-160,'E'),'A07':('TENLEYTOWN–AU',80,-90,'E'),
 'A06':('VAN NESS–UDC',150,-20,'E'),'A05':('CLEVELAND PARK',220,50,'E'),'A04':('WOODLEY PARK',290,120,'W'),
 'A03':('DUPONT CIRCLE',360,190,'W'),'A02':('FARRAGUT NORTH',430,260,'W'),'A01':('METRO\nCENTER',500,330,'NE'),
 'B01':('GALLERY PLACE',600,330,'NE'),'B02':('JUDICIARY SQ',680,330,'S'),'B03':('UNION STATION',760,330,'SE'),
 'B35':('NOMA–GALLAUDET U',810,280,'E'),'B04':('RHODE ISLAND AVE',810,180,'E'),'B05':('BROOKLAND–CUA',810,80,'E'),
 'B06':('FORT TOTTEN',810,-60,'SE'),'B07':('TAKOMA',810,-130,'W'),'B08':('SILVER SPRING',810,-200,'W'),
 'B09':('FOREST GLEN',810,-270,'W'),'B10':('WHEATON',810,-340,'W'),'B11':('GLENMONT',810,-410,'W'),
 # Orange / Silver / Blue trunk
 'K08':('VIENNA',-430,330,'W'),'K07':('DUNN LORING',-350,330,'S'),'K06':('WEST FALLS CHURCH',-270,330,'N'),
 'K05':('EAST FALLS\nCHURCH',-180,330,'S'),'K04':('BALLSTON–MU',-100,330,'N'),'K03':('VIRGINIA SQ–GMU',-20,330,'S'),
 'K02':('CLARENDON',55,330,'N'),'K01':('COURT HOUSE',120,330,'S'),'C05':('ROSSLYN',190,330,'N'),
 'C04':('FOGGY BOTTOM',290,330,'N'),'C03':('FARRAGUT WEST',360,330,'S'),'C02':('MCPHERSON SQ',430,330,'NW'),
 'D01':('FEDERAL TRIANGLE',525,395,'W'),'D02':('SMITHSONIAN',560,430,'W'),'D03':('L’ENFANT\nPLAZA',600,470,'NE'),
 'D04':('FEDERAL CTR SW',670,470,'S'),'D05':('CAPITOL SOUTH',740,470,'N'),'D06':('EASTERN MARKET',810,470,'S'),
 'D07':('POTOMAC AVE',880,470,'N'),'D08':('STADIUM–\nARMORY',950,470,'S'),
 'D09':('MINNESOTA AVE',1000,420,'E'),'D10':('DEANWOOD',1050,370,'E'),'D11':('CHEVERLY',1100,320,'E'),
 'D12':('LANDOVER',1150,270,'E'),'D13':('NEW CARROLLTON',1200,220,'E'),
 'G01':('BENNING\nROAD',1020,470,'S'),'G02':('CAPITOL HEIGHTS',1090,470,'N'),'G03':('ADDISON ROAD',1140,520,'E'),
 'G04':('MORGAN BLVD',1190,570,'E'),'G05':('DOWNTOWN LARGO',1240,620,'E'),
 # Silver west
 'N01':('MCLEAN',-230,280,'E'),'N02':('TYSONS',-280,230,'E'),'N03':('GREENSBORO',-330,180,'E'),
 'N04':('SPRING HILL',-380,130,'E'),'N06':('WIEHLE–RESTON EAST',-450,130,'N'),'N07':('RESTON TOWN CENTER',-520,130,'S'),
 'N08':('HERNDON',-590,130,'N'),'N09':('INNOVATION CENTER',-660,130,'S'),'N10':('DULLES AIRPORT',-730,130,'N'),
 'N11':('LOUDOUN GATEWAY',-800,130,'S'),'N12':('ASHBURN',-870,130,'W'),
 # Blue / Yellow south
 'C06':('ARLINGTON CEMETERY',190,420,'W'),'C07':('PENTAGON',330,560,'SW'),'C08':('PENTAGON CITY',330,630,'W'),
 'C09':('CRYSTAL CITY',330,700,'W'),'C10':('NATIONAL AIRPORT',330,770,'W'),'C11':('POTOMAC YARD',330,840,'W'),
 'C12':('BRADDOCK ROAD',330,910,'W'),'C13':('KING ST–OLD TOWN',330,980,'E'),'J02':('VAN DORN STREET',280,1030,'W'),
 'J03':('FRANCONIA–SPRINGFIELD',230,1080,'W'),'C14':('EISENHOWER AVE',330,1050,'E'),'C15':('HUNTINGTON',330,1120,'E'),
 # Green / Yellow
 'F04':('WATERFRONT',600,540,'E'),'F05':('NAVY YARD–BALLPARK',600,600,'E'),'F06':('ANACOSTIA',600,720,'E'),
 'F07':('CONGRESS HEIGHTS',650,770,'E'),'F08':('SOUTHERN AVE',700,820,'E'),'F09':('NAYLOR ROAD',750,870,'E'),
 'F10':('SUITLAND',800,920,'E'),'F11':('BRANCH AVE',850,970,'E'),
 'F02':('ARCHIVES',600,400,'E'),'E01':('MT VERNON SQ',600,260,'W'),'E02':('SHAW–HOWARD U',600,190,'W'),
 'E03':('U STREET',600,120,'W'),'E04':('COLUMBIA HEIGHTS',600,50,'W'),'E05':('GEORGIA AVE–PETWORTH',600,-20,'W'),
 'E07':('WEST HYATTSVILLE',860,-110,'E'),'E08':('HYATTSVILLE CROSSING',910,-160,'E'),'E09':('COLLEGE PARK',960,-210,'E'),
 'E10':('GREENBELT',1010,-260,'E'),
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
 ('A01','D01'):[(500,370)], ('D03','C07'):[(510,560)], ('E05','B06'):[(640,-60)],
}
RANK = ['OR','SV','BL','YL','GR','RD']   # left-to-right order on shared track (facing direction 0)
PITCH = 7
RIVERS = [
 ([(-300,-720),(-240,-360),(-60,-180),(120,0),(240,330),(240,390),(420,570),(420,700),(500,900),(500,1180)], 30),
 ([(1060,250),(985,410),(975,480),(900,575),(860,590),(700,640),(560,660),(420,660)], 22),
]
def mid(c): return ALIAS.get(c,c)
def P(c): s=ST[mid(c)]; return (s[1],s[2])
# Hand-placed labels in the dense downtown core: (x, baseline y, anchor)
LABEL_AT = {'C02':(424,310,'end'), 'D01':(505,405,'end'), 'D02':(544,442,'end'), 'D03':(616,436,'start')}

# ── Backdrop: drawn under the lines. Stylised, in map units, not geographic. ──
# The DC boundary, cut between border stations (Takoma in, Silver Spring out;
# Deanwood in, Cheverly out; Congress Heights in, Southern Ave out) and
# following the Potomac on the Virginia side.
DC_BOUNDARY = [(-45,-165),(830,-165),(835,-85),(1075,345),(1060,520),(680,790),(500,950),
               (500,900),(420,700),(420,570),(240,390),(240,330),(120,0)]
# Parks as wide soft strokes: Rock Creek Park, the National Mall.
PARKS = [([(265,300),(330,200),(430,100),(470,-20),(480,-160)], 26),
         ([(262,425),(500,425)], 34)]
# (text, x, y): centred.
PLACES = [('WASHINGTON',705,140),('DC',705,158),('MARYLAND',1000,80),('MARYLAND',1000,800),
          ('VIRGINIA',-60,620),('VIRGINIA',-300,40)]
# (text, x, y, angle): centred on the river.
WATER = [('POTOMAC RIVER',330,480,45),('ANACOSTIA RIVER',780,615,-17.4)]
PLACE_SIZE = 13; PLACE_TRACK = 3
