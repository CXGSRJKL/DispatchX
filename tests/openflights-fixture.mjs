// Small, hand-written OpenFlights-format fixtures (real airport coordinates, fictional route list)
export const AIRLINES = [
  '1,"Skyline Test Air","\\N","SK","SKT","SKYLINE","United Kingdom","Y"',
  '2,"Dormant Wings","\\N","DW","DWG","DORMANT","Spain","N"',
  '3,"Zero Routes","\\N","ZR","ZRO","ZERO","France","Y"'
].join('\n');

export const AIRPORTS = [
  '1,"London Heathrow Airport","London","United Kingdom","LHR","EGLL",51.4706,-0.461941,83,0,"E","Europe/London","airport","OurAirports"',
  '2,"Paris Charles de Gaulle Airport","Paris","France","CDG","LFPG",49.012798,2.55,392,1,"E","Europe/Paris","airport","OurAirports"',
  '3,"Amsterdam Airport Schiphol","Amsterdam","Netherlands","AMS","EHAM",52.308601,4.76389,-11,1,"E","Europe/Amsterdam","airport","OurAirports"',
  '4,"Frankfurt am Main Airport","Frankfurt","Germany","FRA","EDDF",50.033333,8.570556,364,1,"E","Europe/Berlin","airport","OurAirports"',
  '5,"Madrid Barajas International Airport","Madrid","Spain","MAD","LEMD",40.471926,-3.56264,998,1,"E","Europe/Madrid","airport","OurAirports"',
  '6,"Athens Eleftherios Venizelos International Airport","Athens","Greece","ATH","LGAV",37.9364,23.9445,308,2,"E","Europe/Athens","airport","OurAirports"',
  '7,"John F Kennedy International Airport","New York","United States","JFK","KJFK",40.639801,-73.7789,13,-5,"A","America/New_York","airport","OurAirports"',
  '8,"Gatwick, Airport","London","United Kingdom","LGW","EGKK",51.148102,-0.190278,202,0,"E","Europe/London","airport","OurAirports"',
  '9,"Edinburgh Airport","Edinburgh","United Kingdom","EDI","EGPH",55.95,-3.3725,135,0,"E","Europe/London","airport","OurAirports"'
].join('\n');

export const ROUTES = [
  'SK,1,LHR,1,CDG,2,\\N,0,320 32N',
  'SK,1,CDG,2,LHR,1,\\N,0,320',
  'SK,1,LHR,1,AMS,3,\\N,0,320 321',
  'SK,1,LHR,1,FRA,4,\\N,0,320 32N',
  'SK,1,LHR,1,MAD,5,\\N,0,320',
  'SK,1,LHR,1,ATH,6,\\N,0,320 321',
  'SK,1,LHR,1,EDI,9,\\N,0,320',
  'SK,1,LHR,1,JFK,7,\\N,0,77W 789',
  'SK,1,LHR,1,LGW,8,Y,1,320',
  'DW,2,MAD,5,CDG,2,\\N,0,320'
].join('\n');

