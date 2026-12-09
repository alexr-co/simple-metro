# The Metro network for the live map: station names, which stations each line
# serves, and names for the backdrop. Stations are drawn at their real
# locations (latlon.json) and lines follow the real track (tracks.json).

# map id: label. Transfer stations use their first platform code.
NAMES = {
 'A15':'SHADY GROVE', 'A14':'ROCKVILLE', 'A13':'TWINBROOK', 'A12':'NORTH BETHESDA',
 'A11':'GROSVENOR–STRATHMORE', 'A10':'MEDICAL CENTER', 'A09':'BETHESDA', 'A08':'FRIENDSHIP HEIGHTS',
 'A07':'TENLEYTOWN–AU', 'A06':'VAN NESS–UDC', 'A05':'CLEVELAND PARK', 'A04':'WOODLEY PARK',
 'A03':'DUPONT CIRCLE', 'A02':'FARRAGUT NORTH', 'A01':'METRO CENTER', 'B01':'GALLERY PLACE',
 'B02':'JUDICIARY SQ', 'B03':'UNION STATION', 'B35':'NOMA–GALLAUDET U', 'B04':'RHODE ISLAND AVE',
 'B05':'BROOKLAND–CUA', 'B06':'FORT TOTTEN', 'B07':'TAKOMA', 'B08':'SILVER SPRING',
 'B09':'FOREST GLEN', 'B10':'WHEATON', 'B11':'GLENMONT', 'K08':'VIENNA',
 'K07':'DUNN LORING', 'K06':'WEST FALLS CHURCH', 'K05':'EAST FALLS CHURCH', 'K04':'BALLSTON–MU',
 'K03':'VIRGINIA SQ–GMU', 'K02':'CLARENDON', 'K01':'COURT HOUSE', 'C05':'ROSSLYN',
 'C04':'FOGGY BOTTOM', 'C03':'FARRAGUT WEST', 'C02':'MCPHERSON SQ', 'D01':'FEDERAL TRIANGLE',
 'D02':'SMITHSONIAN', 'D03':'L’ENFANT PLAZA', 'D04':'FEDERAL CTR SW', 'D05':'CAPITOL SOUTH',
 'D06':'EASTERN MARKET', 'D07':'POTOMAC AVE', 'D08':'STADIUM– ARMORY', 'D09':'MINNESOTA AVE',
 'D10':'DEANWOOD', 'D11':'CHEVERLY', 'D12':'LANDOVER', 'D13':'NEW CARROLLTON',
 'G01':'BENNING ROAD', 'G02':'CAPITOL HEIGHTS', 'G03':'ADDISON ROAD', 'G04':'MORGAN BLVD',
 'G05':'DOWNTOWN LARGO', 'N01':'MCLEAN', 'N02':'TYSONS', 'N03':'GREENSBORO',
 'N04':'SPRING HILL', 'N06':'WIEHLE–RESTON EAST', 'N07':'RESTON TOWN CENTER', 'N08':'HERNDON',
 'N09':'INNOVATION CENTER', 'N10':'DULLES AIRPORT', 'N11':'LOUDOUN GATEWAY', 'N12':'ASHBURN',
 'C06':'ARLINGTON CEMETERY', 'C07':'PENTAGON', 'C08':'PENTAGON CITY', 'C09':'CRYSTAL CITY',
 'C10':'NATIONAL AIRPORT', 'C11':'POTOMAC YARD', 'C12':'BRADDOCK ROAD', 'C13':'KING ST–OLD TOWN',
 'J02':'VAN DORN STREET', 'J03':'FRANCONIA–SPRINGFIELD', 'C14':'EISENHOWER AVE', 'C15':'HUNTINGTON',
 'F04':'WATERFRONT', 'F05':'NAVY YARD–BALLPARK', 'F06':'ANACOSTIA', 'F07':'CONGRESS HEIGHTS',
 'F08':'SOUTHERN AVE', 'F09':'NAYLOR ROAD', 'F10':'SUITLAND', 'F11':'BRANCH AVE',
 'F02':'ARCHIVES', 'E01':'MT VERNON SQ', 'E02':'SHAW–HOWARD U', 'E03':'U STREET',
 'E04':'COLUMBIA HEIGHTS', 'E05':'GEORGIA AVE–PETWORTH', 'E07':'WEST HYATTSVILLE', 'E08':'HYATTSVILLE CROSSING',
 'E09':'COLLEGE PARK', 'E10':'GREENBELT',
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
RANK = ['OR','SV','BL','YL','GR','RD']   # left-to-right order on shared track (facing direction 0)
PITCH = 6                                # map units between lines on shared track
def mid(c): return ALIAS.get(c,c)

# ── Backdrop names (the shapes come from geo.json). ──
# (text, lat, lon): centred.
PLACES = [('WASHINGTON',38.958,-77.037),('DC',38.951,-77.037),('MARYLAND',39.03,-76.98),
          ('MARYLAND',38.82,-76.87),('VIRGINIA',38.82,-77.21),('VIRGINIA',38.86,-77.36)]
# (text, lat, lon, angle): centred on the river.
WATER = [('POTOMAC RIVER',38.812,-77.036,-78),('ANACOSTIA RIVER',38.877,-76.972,-40)]
