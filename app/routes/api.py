import math
import random
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

import requests
from flask import Blueprint, jsonify, request

api_bp = Blueprint('api', __name__)

OPENSKY_STATES = 'https://opensky-network.org/api/states/all'
OPENSKY_ROUTES = 'https://opensky-network.org/api/routes'
OPENSKY_AIRPORT = 'https://opensky-network.org/api/airports'

ADSBIOL_BASE = 'https://api.adsb.lol/v2'
HEXDB_BASE   = 'https://hexdb.io/api/v1/aircraft'

# Two broad regions whose union covers virtually all scheduled commercial traffic.
# Each circle is 4500 nm radius; together they reach every ocean basin.
_ADSBIOL_REGIONS = [
    (40, -40, 4500),   # Atlantic corridor — NA, Europe, N Africa, Middle East
    (25, 105, 4500),   # Asia-Pacific     — S/SE Asia, Oceania, E Asia, Pacific
]

AIRPORTS = [
    {'icao': 'KJFK', 'iata': 'JFK', 'name': 'John F. Kennedy Intl', 'city': 'New York', 'country': 'United States', 'lat': 40.6413, 'lon': -73.7781},
    {'icao': 'KLAX', 'iata': 'LAX', 'name': 'Los Angeles Intl', 'city': 'Los Angeles', 'country': 'United States', 'lat': 33.9425, 'lon': -118.4081},
    {'icao': 'KORD', 'iata': 'ORD', 'name': "O'Hare Intl", 'city': 'Chicago', 'country': 'United States', 'lat': 41.9742, 'lon': -87.9073},
    {'icao': 'KATL', 'iata': 'ATL', 'name': 'Hartsfield-Jackson Atlanta', 'city': 'Atlanta', 'country': 'United States', 'lat': 33.6407, 'lon': -84.4277},
    {'icao': 'EGLL', 'iata': 'LHR', 'name': 'London Heathrow', 'city': 'London', 'country': 'United Kingdom', 'lat': 51.4706, 'lon': -0.4619},
    {'icao': 'LFPG', 'iata': 'CDG', 'name': 'Paris Charles de Gaulle', 'city': 'Paris', 'country': 'France', 'lat': 49.0097, 'lon': 2.5479},
    {'icao': 'EDDF', 'iata': 'FRA', 'name': 'Frankfurt Airport', 'city': 'Frankfurt', 'country': 'Germany', 'lat': 50.0506, 'lon': 8.5706},
    {'icao': 'EHAM', 'iata': 'AMS', 'name': 'Amsterdam Schiphol', 'city': 'Amsterdam', 'country': 'Netherlands', 'lat': 52.3105, 'lon': 4.7683},
    {'icao': 'RJTT', 'iata': 'HND', 'name': 'Tokyo Haneda', 'city': 'Tokyo', 'country': 'Japan', 'lat': 35.5494, 'lon': 139.7798},
    {'icao': 'RJAA', 'iata': 'NRT', 'name': 'Narita Intl', 'city': 'Tokyo', 'country': 'Japan', 'lat': 35.7720, 'lon': 140.3929},
    {'icao': 'ZBAA', 'iata': 'PEK', 'name': 'Beijing Capital Intl', 'city': 'Beijing', 'country': 'China', 'lat': 40.0799, 'lon': 116.5861},
    {'icao': 'ZSPD', 'iata': 'PVG', 'name': 'Shanghai Pudong Intl', 'city': 'Shanghai', 'country': 'China', 'lat': 31.1443, 'lon': 121.8083},
    {'icao': 'OMDB', 'iata': 'DXB', 'name': 'Dubai Intl', 'city': 'Dubai', 'country': 'UAE', 'lat': 25.2532, 'lon': 55.3657},
    {'icao': 'YSSY', 'iata': 'SYD', 'name': 'Sydney Kingsford Smith', 'city': 'Sydney', 'country': 'Australia', 'lat': -33.9461, 'lon': 151.1772},
    {'icao': 'YBBN', 'iata': 'BNE', 'name': 'Brisbane Airport', 'city': 'Brisbane', 'country': 'Australia', 'lat': -27.3842, 'lon': 153.1175},
    {'icao': 'CYYZ', 'iata': 'YYZ', 'name': 'Toronto Pearson', 'city': 'Toronto', 'country': 'Canada', 'lat': 43.6777, 'lon': -79.6248},
    {'icao': 'CYVR', 'iata': 'YVR', 'name': 'Vancouver Intl', 'city': 'Vancouver', 'country': 'Canada', 'lat': 49.1967, 'lon': -123.1815},
    {'icao': 'VIDP', 'iata': 'DEL', 'name': 'Indira Gandhi Intl', 'city': 'New Delhi', 'country': 'India', 'lat': 28.5562, 'lon': 77.1000},
    {'icao': 'WSSS', 'iata': 'SIN', 'name': 'Singapore Changi', 'city': 'Singapore', 'country': 'Singapore', 'lat': 1.3644, 'lon': 103.9915},
    {'icao': 'RKSI', 'iata': 'ICN', 'name': 'Incheon Intl', 'city': 'Seoul', 'country': 'South Korea', 'lat': 37.4602, 'lon': 126.4407},
    {'icao': 'SBGR', 'iata': 'GRU', 'name': 'São Paulo/Guarulhos', 'city': 'São Paulo', 'country': 'Brazil', 'lat': -23.4356, 'lon': -46.4731},
    {'icao': 'MMMX', 'iata': 'MEX', 'name': 'Mexico City Intl', 'city': 'Mexico City', 'country': 'Mexico', 'lat': 19.4363, 'lon': -99.0721},
    {'icao': 'LEMD', 'iata': 'MAD', 'name': 'Adolfo Suárez Madrid-Barajas', 'city': 'Madrid', 'country': 'Spain', 'lat': 40.4983, 'lon': -3.5676},
    {'icao': 'LIRF', 'iata': 'FCO', 'name': 'Rome Fiumicino', 'city': 'Rome', 'country': 'Italy', 'lat': 41.8003, 'lon': 12.2389},
    {'icao': 'VHHH', 'iata': 'HKG', 'name': 'Hong Kong Intl', 'city': 'Hong Kong', 'country': 'Hong Kong', 'lat': 22.3080, 'lon': 113.9185},
]

# ── cache + config ──────────────────────────────────────────────
_cache = {}
_ROUTE_TTL = 3600
_STATES_TTL = 10
_GEO_TTL = 86400
_CACHE_MAX = 2000  # evict oldest 10 % when exceeded
_REFRESH_COOLDOWN = 15  # seconds between forced-refresh (?refresh=1) requests
_last_force_refresh = 0.0
_LIVE_TTL = 30   # adsb.lol poll interval — respectful of a free community service
_HEXDB_TTL = 86400 * 7  # aircraft registration is stable; cache a week

COUNTRIES_GEOJSON_URL = 'https://raw.githubusercontent.com/datasets/geo-countries/master/data/countries.geojson'

ICAO_INDEX = {apt['icao']: apt for apt in AIRPORTS}

_AIRLINE_PREFIXES = {
    'AAL': 'American Airlines', 'AA': 'American Airlines',
    'UAL': 'United Airlines', 'UA': 'United Airlines',
    'DAL': 'Delta Air Lines', 'DL': 'Delta Air Lines',
    'BAW': 'British Airways', 'BA': 'British Airways',
    'DLH': 'Lufthansa', 'LH': 'Lufthansa',
    'AFR': 'Air France', 'AF': 'Air France',
    'ACA': 'Air Canada', 'AC': 'Air Canada',
    'QFA': 'Qantas', 'QF': 'Qantas',
    'UAE': 'Emirates', 'EK': 'Emirates',
    'JAL': 'Japan Airlines', 'JL': 'Japan Airlines',
    'ANA': 'All Nippon Airways', 'NH': 'All Nippon Airways',
    'CPA': 'Cathay Pacific', 'CX': 'Cathay Pacific',
    'SIA': 'Singapore Airlines', 'SQ': 'Singapore Airlines',
    'KAL': 'Korean Air', 'KE': 'Korean Air',
    'CES': 'China Eastern Airlines', 'MU': 'China Eastern Airlines',
    'CCA': 'Air China', 'CA': 'Air China',
    'CSN': 'China Southern Airlines', 'CZ': 'China Southern Airlines',
    'EIN': 'Aer Lingus', 'EI': 'Aer Lingus',
    'FR': 'Ryanair',
    'VIR': 'Virgin Atlantic', 'VS': 'Virgin Atlantic',
    'TAP': 'TAP Air Portugal', 'TP': 'TAP Air Portugal',
    'IBE': 'Iberia', 'IB': 'Iberia',
    'THA': 'Thai Airways', 'TG': 'Thai Airways',
    'MAS': 'Malaysia Airlines', 'MH': 'Malaysia Airlines',
    'GAI': 'Garuda Indonesia', 'GA': 'Garuda Indonesia',
    'PAL': 'Philippine Airlines', 'PR': 'Philippine Airlines',
    'AIC': 'Air India', 'AI': 'Air India',
    'ETH': 'Ethiopian Airlines', 'ET': 'Ethiopian Airlines',
    'MSR': 'EgyptAir', 'MS': 'EgyptAir',
    'SAA': 'South African Airways', 'SA': 'South African Airways',
    'AZA': 'ITA Airways', 'AZ': 'ITA Airways',
    'KLM': 'KLM Royal Dutch Airlines', 'KL': 'KLM',
    'SAS': 'Scandinavian Airlines', 'SK': 'Scandinavian Airlines',
    'FIN': 'Finnair', 'AY': 'Finnair',
    'SWR': 'Swiss International Air Lines', 'LX': 'Swiss International Air Lines',
    'BEL': 'Brussels Airlines', 'SN': 'Brussels Airlines',
    'LOT': 'LOT Polish Airlines', 'LO': 'LOT Polish Airlines',
    'TVR': 'Transavia', 'HV': 'Transavia',
    'EZY': 'easyJet', 'U2': 'easyJet',
    'RYR': 'Ryanair',
    'WZZ': 'Wizz Air', 'W6': 'Wizz Air',
    'NAX': 'Norwegian Air', 'DY': 'Norwegian Air',
}

# ── Tier 1: Fleet composition DB (static, ~40 major carriers) ──
_FLEET_DB = {
    'American Airlines': {'iata':'AA', 'fleet':{'B738':45,'B739':20,'B38M':15,'A321':30,'B77W':10,'B789':15}},
    'United Airlines': {'iata':'UA', 'fleet':{'B738':60,'B739':15,'B38M':20,'B77W':12,'B789':25,'B763':8}},
    'Delta Air Lines': {'iata':'DL', 'fleet':{'B738':40,'A321':35,'A320':20,'B763':15,'B77W':10,'A339':12,'A359':8}},
    'British Airways': {'iata':'BA', 'fleet':{'B77W':18,'B789':20,'B78X':10,'A320':30,'A321':25,'A388':12,'B738':15}},
    'Lufthansa': {'iata':'LH', 'fleet':{'A320':40,'A321':35,'A339':10,'A359':12,'B748':8,'A388':6,'B789':5}},
    'Air France': {'iata':'AF', 'fleet':{'A320':35,'A321':30,'B77W':10,'B789':15,'A359':12,'A388':4,'A339':8}},
    'Air Canada': {'iata':'AC', 'fleet':{'B738':25,'B789':20,'B77W':8,'A321':15,'A320':10,'E195':12}},
    'Qantas': {'iata':'QF', 'fleet':{'B738':40,'A339':6,'B789':12,'A332':4,'B739':10}},
    'Emirates': {'iata':'EK', 'fleet':{'A388':115,'B77W':25,'B779':5}},
    'Japan Airlines': {'iata':'JL', 'fleet':{'B738':30,'B739':15,'B789':10,'B77W':8,'A359':6,'B763':4}},
    'All Nippon Airways': {'iata':'NH', 'fleet':{'B738':25,'B739':10,'B789':15,'B78X':8,'B77W':6,'A320':12,'A321':8}},
    'Cathay Pacific': {'iata':'CX', 'fleet':{'A359':18,'B77W':14,'B779':6,'A321':20,'A320':10}},
    'Singapore Airlines': {'iata':'SQ', 'fleet':{'A388':8,'B77W':15,'B789':12,'A359':14,'A339':6}},
    'Korean Air': {'iata':'KE', 'fleet':{'B738':30,'B77W':10,'B789':8,'A333':6,'A359':4,'B739':12}},
    'China Eastern Airlines': {'iata':'MU', 'fleet':{'B738':50,'A320':40,'A321':25,'B77W':6,'B789':8,'A333':4}},
    'Air China': {'iata':'CA', 'fleet':{'B738':35,'B77W':8,'B789':10,'A320':20,'A321':12,'B763':4}},
    'China Southern Airlines': {'iata':'CZ', 'fleet':{'B738':45,'A320':30,'A321':15,'B77W':6,'B789':8,'A333':4}},
    'Ryanair': {'iata':'FR', 'fleet':{'B738':450}},
    'Virgin Atlantic': {'iata':'VS', 'fleet':{'B789':12,'B78X':6,'A359':8,'A333':4,'B744':2}},
    'TAP Air Portugal': {'iata':'TP', 'fleet':{'A320':15,'A321':10,'A339':6,'A359':4}},
    'Iberia': {'iata':'IB', 'fleet':{'A320':20,'A321':18,'B738':15,'A333':6,'A359':4}},
    'Thai Airways': {'iata':'TG', 'fleet':{'B77W':12,'B789':8,'A359':6,'A35K':4,'B773':4}},
    'Malaysia Airlines': {'iata':'MH', 'fleet':{'B738':18,'B77W':6,'A330':4,'A339':2}},
    'Garuda Indonesia': {'iata':'GA', 'fleet':{'B738':35,'B739':10,'B73M':8,'A330':4,'A359':2}},
    'Philippine Airlines': {'iata':'PR', 'fleet':{'B738':25,'B77W':4,'A321':6,'A333':2}},
    'Air India': {'iata':'AI', 'fleet':{'B738':30,'B77W':6,'B789':8,'A320':15,'A321':10,'A359':4}},
    'Ethiopian Airlines': {'iata':'ET', 'fleet':{'B738':20,'B789':8,'B77W':6,'A359':4,'A35K':2}},
    'EgyptAir': {'iata':'MS', 'fleet':{'B738':25,'A320':15,'A321':8,'B77W':4,'B789':2}},
    'South African Airways': {'iata':'SA', 'fleet':{'B738':15,'A320':10,'A333':4,'B739':6}},
    'ITA Airways': {'iata':'AZ', 'fleet':{'A320':20,'A321':15,'A339':4,'A359':6,'E195':8}},
    'KLM Royal Dutch Airlines': {'iata':'KL', 'fleet':{'B738':45,'B73M':10,'A339':6,'A359':8,'B789':12}},
    'Scandinavian Airlines': {'iata':'SK', 'fleet':{'B738':25,'B739':10,'B73M':8,'A320':15,'A321':10,'A320neo':6}},
    'Finnair': {'iata':'AY', 'fleet':{'A320':15,'A321':10,'A359':8,'B789':4,'A333':2}},
    'Swiss International Air Lines': {'iata':'LX', 'fleet':{'A320':20,'A321':15,'A333':6,'A359':4}},
    'Brussels Airlines': {'iata':'SN', 'fleet':{'B738':15,'A319':10,'A333':4}},
    'LOT Polish Airlines': {'iata':'LO', 'fleet':{'B738':12,'E175':8,'B789':4,'A320':6}},
    'Transavia': {'iata':'HV', 'fleet':{'B738':50}},
    'easyJet': {'iata':'U2', 'fleet':{'A319':40,'A320':60,'A321':20}},
    'Wizz Air': {'iata':'W6', 'fleet':{'A320':35,'A321':25,'B738':15}},
    'Norwegian Air': {'iata':'DY', 'fleet':{'B738':40,'B739':15,'B789':10,'B38M':8}},
}

# ── Tier 3: Aircraft types DB (mirrors JS TYPE_DB) ───────────────
_TYPE_DB = {
    'BCS1': {'name':'Airbus A220-100','cat':'narrow-body','mfr':'airbus'},
    'BCS3': {'name':'Airbus A220-300','cat':'narrow-body','mfr':'airbus'},
    'A304': {'name':'Airbus A300B4','cat':'wide-body','mfr':'airbus'},
    'A306': {'name':'Airbus A300-600','cat':'wide-body','mfr':'airbus'},
    'A310': {'name':'Airbus A310','cat':'wide-body','mfr':'airbus'},
    'A318': {'name':'Airbus A318','cat':'narrow-body','mfr':'airbus'},
    'A319': {'name':'Airbus A319','cat':'narrow-body','mfr':'airbus'},
    'A319CJ': {'name':'Airbus A319CJ','cat':'narrow-body','mfr':'airbus'},
    'A320': {'name':'Airbus A320','cat':'narrow-body','mfr':'airbus'},
    'A320neo': {'name':'Airbus A320neo','cat':'narrow-body','mfr':'airbus'},
    'A321': {'name':'Airbus A321','cat':'narrow-body','mfr':'airbus'},
    'A321neo': {'name':'Airbus A321neo','cat':'narrow-body','mfr':'airbus'},
    'A321XLR': {'name':'Airbus A321XLR','cat':'narrow-body','mfr':'airbus'},
    'A332': {'name':'Airbus A330-200','cat':'wide-body','mfr':'airbus'},
    'A333': {'name':'Airbus A330-300','cat':'wide-body','mfr':'airbus'},
    'A338': {'name':'Airbus A330-800neo','cat':'wide-body','mfr':'airbus'},
    'A339': {'name':'Airbus A330-900neo','cat':'wide-body','mfr':'airbus'},
    'A342': {'name':'Airbus A340-200','cat':'wide-body','mfr':'airbus'},
    'A343': {'name':'Airbus A340-300','cat':'wide-body','mfr':'airbus'},
    'A345': {'name':'Airbus A340-500','cat':'wide-body','mfr':'airbus'},
    'A346': {'name':'Airbus A340-600','cat':'wide-body','mfr':'airbus'},
    'A359': {'name':'Airbus A350-900','cat':'wide-body','mfr':'airbus'},
    'A35K': {'name':'Airbus A350-1000','cat':'wide-body','mfr':'airbus'},
    'A388': {'name':'Airbus A380-800','cat':'superjumbo','mfr':'airbus'},
    'B712': {'name':'Boeing 717-200','cat':'narrow-body','mfr':'boeing'},
    'B733': {'name':'Boeing 737-300','cat':'narrow-body','mfr':'boeing'},
    'B734': {'name':'Boeing 737-400','cat':'narrow-body','mfr':'boeing'},
    'B735': {'name':'Boeing 737-500','cat':'narrow-body','mfr':'boeing'},
    'B736': {'name':'Boeing 737-600','cat':'narrow-body','mfr':'boeing'},
    'B737': {'name':'Boeing 737-700','cat':'narrow-body','mfr':'boeing'},
    'B738': {'name':'Boeing 737-800','cat':'narrow-body','mfr':'boeing'},
    'B739': {'name':'Boeing 737-900','cat':'narrow-body','mfr':'boeing'},
    'B37M': {'name':'Boeing 737 MAX 8','cat':'narrow-body','mfr':'boeing'},
    'B38M': {'name':'Boeing 737 MAX 9','cat':'narrow-body','mfr':'boeing'},
    'B39M': {'name':'Boeing 737 MAX 10','cat':'narrow-body','mfr':'boeing'},
    'B744': {'name':'Boeing 747-400','cat':'wide-body','mfr':'boeing'},
    'B748': {'name':'Boeing 747-8','cat':'wide-body','mfr':'boeing'},
    'B74F': {'name':'Boeing 747 Freighter','cat':'freighter','mfr':'boeing'},
    'B752': {'name':'Boeing 757-200','cat':'narrow-body','mfr':'boeing'},
    'B753': {'name':'Boeing 757-300','cat':'narrow-body','mfr':'boeing'},
    'B762': {'name':'Boeing 767-300','cat':'wide-body','mfr':'boeing'},
    'B763': {'name':'Boeing 767-300ER','cat':'wide-body','mfr':'boeing'},
    'B764': {'name':'Boeing 767-400ER','cat':'wide-body','mfr':'boeing'},
    'B772': {'name':'Boeing 777-200','cat':'wide-body','mfr':'boeing'},
    'B773': {'name':'Boeing 777-300','cat':'wide-body','mfr':'boeing'},
    'B779': {'name':'Boeing 777-8','cat':'wide-body','mfr':'boeing'},
    'B77L': {'name':'Boeing 777-200LR','cat':'wide-body','mfr':'boeing'},
    'B77W': {'name':'Boeing 777-300ER','cat':'wide-body','mfr':'boeing'},
    'B788': {'name':'Boeing 787-8 Dreamliner','cat':'wide-body','mfr':'boeing'},
    'B789': {'name':'Boeing 787-9 Dreamliner','cat':'wide-body','mfr':'boeing'},
    'B78X': {'name':'Boeing 787-10 Dreamliner','cat':'wide-body','mfr':'boeing'},
    'E120': {'name':'Embraer ERJ-120','cat':'regional','mfr':'embraer'},
    'E135': {'name':'Embraer ERJ-135','cat':'regional','mfr':'embraer'},
    'E145': {'name':'Embraer ERJ-145','cat':'regional','mfr':'embraer'},
    'E170': {'name':'Embraer E170','cat':'regional','mfr':'embraer'},
    'E175': {'name':'Embraer E175','cat':'regional','mfr':'embraer'},
    'E190': {'name':'Embraer E190','cat':'regional','mfr':'embraer'},
    'E195': {'name':'Embraer E195','cat':'regional','mfr':'embraer'},
    'E290': {'name':'Embraer E195-E2','cat':'regional','mfr':'embraer'},
    'E17E': {'name':'Embraer E175-E2','cat':'regional','mfr':'embraer'},
    'AT30': {'name':'ATR 42-300','cat':'regional','mfr':'airbus'},
    'AT45': {'name':'ATR 42-500','cat':'regional','mfr':'airbus'},
    'AT76': {'name':'ATR 72-600','cat':'regional','mfr':'airbus'},
    'CRJ2': {'name':'Bombardier CRJ-200','cat':'regional','mfr':'bombardier'},
    'CRJ7': {'name':'Bombardier CRJ-700','cat':'regional','mfr':'bombardier'},
    'CRJ9': {'name':'Bombardier CRJ-900','cat':'regional','mfr':'bombardier'},
    'CRJX': {'name':'Bombardier CRJ-1000','cat':'regional','mfr':'bombardier'},
    'DH8A': {'name':'Dash 8-100','cat':'turboprop','mfr':'dehavilland'},
    'DH8B': {'name':'Dash 8-200','cat':'turboprop','mfr':'dehavilland'},
    'DH8C': {'name':'Dash 8-300','cat':'turboprop','mfr':'dehavilland'},
    'DH8D': {'name':'Dash 8-400','cat':'turboprop','mfr':'dehavilland'},
    'SU95': {'name':'Sukhoi Superjet-100','cat':'narrow-body','mfr':'sukhoi'},
    'C919': {'name':'COMAC C919','cat':'narrow-body','mfr':'comac'},
    'IL96': {'name':'Ilyushin Il-96','cat':'wide-body','mfr':'ilyushin'},
    'TU134': {'name':'Tupolev Tu-134','cat':'narrow-body','mfr':'tupolev'},
    'TU154': {'name':'Tupolev Tu-154','cat':'narrow-body','mfr':'tupolev'},
    'MD80': {'name':'McDonnell Douglas MD-80','cat':'narrow-body','mfr':'mcdonnell-douglas'},
    'MD83': {'name':'McDonnell Douglas MD-83','cat':'narrow-body','mfr':'mcdonnell-douglas'},
    'MD88': {'name':'McDonnell Douglas MD-88','cat':'narrow-body','mfr':'mcdonnell-douglas'},
    'MD11': {'name':'McDonnell Douglas MD-11','cat':'wide-body','mfr':'mcdonnell-douglas'},
    'MDC9': {'name':'McDonnell Douglas DC-9','cat':'narrow-body','mfr':'mcdonnell-douglas'},
    'F70': {'name':'Fokker 70','cat':'regional','mfr':'fokker'},
    'F100': {'name':'Fokker 100','cat':'regional','mfr':'fokker'},
    'G150': {'name':'Gulfstream G150','cat':'business-jet','mfr':'gulfstream'},
    'G200': {'name':'Gulfstream G200','cat':'business-jet','mfr':'gulfstream'},
    'G300': {'name':'Gulfstream G300S','cat':'business-jet','mfr':'gulfstream'},
    'G400': {'name':'Gulfstream G400','cat':'business-jet','mfr':'gulfstream'},
    'G450': {'name':'Gulfstream G450','cat':'business-jet','mfr':'gulfstream'},
    'G500': {'name':'Gulfstream G500','cat':'business-jet','mfr':'gulfstream'},
    'G550': {'name':'Gulfstream G550','cat':'business-jet','mfr':'gulfstream'},
    'G600': {'name':'Gulfstream G600','cat':'business-jet','mfr':'gulfstream'},
    'F900': {'name':'Dassault Falcon 900','cat':'business-jet','mfr':'dassault'},
    'F2000': {'name':'Dassault Falcon 2000','cat':'business-jet','mfr':'dassault'},
    'F7X': {'name':'Dassault Falcon 7X','cat':'business-jet','mfr':'dassault'},
    'F8X': {'name':'Dassault Falcon 8X','cat':'business-jet','mfr':'dassault'},
    'C500': {'name':'Cessna Citation CJ2+','cat':'business-jet','mfr':'cessna'},
    'C510': {'name':'Cessna Citation Mustang','cat':'business-jet','mfr':'cessna'},
    'C525': {'name':'Cessna Citation Bravo','cat':'business-jet','mfr':'cessna'},
    'C560': {'name':'Cessna Citation V','cat':'business-jet','mfr':'cessna'},
    'C68A': {'name':'Cessna Citation Sovereign','cat':'business-jet','mfr':'cessna'},
    'C700': {'name':'Cessna Citation CJ3+','cat':'business-jet','mfr':'cessna'},
    'LJ35': {'name':'Learjet 35','cat':'business-jet','mfr':'gulfstream'},
    'LJ45': {'name':'Learjet 45','cat':'business-jet','mfr':'gulfstream'},
    'LJ60': {'name':'Learjet 60','cat':'business-jet','mfr':'gulfstream'},
    'PC12': {'name':'Pilatus PC-12','cat':'turboprop','mfr':'pilatus'},
    'PC24': {'name':'Pilatus PC-24','cat':'business-jet','mfr':'pilatus'},
    'BE9L': {'name':'Beechcraft King Air 90','cat':'turboprop','mfr':'beechcraft'},
    'BE1H': {'name':'Beechcraft King Air 350','cat':'turboprop','mfr':'beechcraft'},
    'AN124': {'name':'Antonov An-124','cat':'freighter','mfr':'antonov'},
    'AN225': {'name':'Antonov An-225','cat':'freighter','mfr':'antonov'},
    'L101': {'name':'Lockheed L-1011 TriStar','cat':'wide-body','mfr':'lockheed'},
    'LC40': {'name':'Lockheed C-130 Hercules','cat':'military','mfr':'lockheed'},
}


def _enrich_flight_with_fleet(flight):
    """Attach fleet composition data to a flight based on its airline."""
    airline = flight.get('airline')
    if not airline or airline not in _FLEET_DB:
        return flight
    fleet_info = _FLEET_DB[airline]
    total = sum(fleet_info['fleet'].values())
    fleet_list = [{'type': t, 'count': c, 'pct': round(c / total * 100)} for t, c in sorted(fleet_info['fleet'].items(), key=lambda x: -x[1])]
    flight['airline_fleet'] = {
        'iata': fleet_info['iata'],
        'total_aircraft': total,
        'types': fleet_list,
    }
    return flight


def _resolve_airline(callsign):
    cs = (callsign or '').strip().upper()
    if len(cs) < 2:
        return None
    # try 3-letter ICAO prefix first, then 2-letter IATA
    for n in (3, 2):
        prefix = cs[:n]
        if prefix in _AIRLINE_PREFIXES:
            return _AIRLINE_PREFIXES[prefix]
    return None


def _cache_get(key, ttl=0):
    row = _cache.get(key)
    if row and time.time() - row['ts'] < ttl:
        return row['data']
    return None


def _cache_set(key, data):
    _cache[key] = {'data': data, 'ts': time.time()}
    if len(_cache) > _CACHE_MAX:
        oldest = sorted(_cache, key=lambda k: _cache[k]['ts'])[:_CACHE_MAX // 10]
        for k in oldest:
            del _cache[k]


def haversine_nm(lat1, lon1, lat2, lon2):
    r = 3440.065
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def _great_circle_bearing(lat1, lon1, lat2, lon2):
    """Compute initial bearing (degrees) from point 1 to point 2."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    x = math.sin(dl) * math.cos(p2)
    y = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def airport_for_icao(code):
    if not code:
        return None
    code = code.strip().upper()
    if code in ICAO_INDEX:
        return ICAO_INDEX[code]

    key = f'apt:{code}'
    cached = _cache_get(key, _ROUTE_TTL)
    if cached:
        return cached

    try:
        resp = requests.get(OPENSKY_AIRPORT, params={'icao': code}, timeout=6)
        if resp.status_code == 200:
            row = resp.json() or {}
            if row.get('latitude') is not None:
                apt = {
                    'icao': code,
                    'iata': (row.get('iata') or code[:3]).strip(),
                    'name': row.get('name') or code,
                    'city': row.get('municipality') or row.get('name') or code,
                    'country': row.get('country_name') or row.get('country') or 'Unknown',
                    'lat': float(row['latitude']),
                    'lon': float(row['longitude']),
                }
                _cache_set(key, apt)
                return apt
    except Exception as exc:
        print(f'OpenSky airport error for {code}: {exc}')

    return {
        'icao': code,
        'iata': code[:3],
        'name': code,
        'city': 'Unknown',
        'country': 'Unknown',
        'lat': 0.0,
        'lon': 0.0,
    }


def enrich_leg(origin, dest, velocity_kts=None, progress=None):
    if not origin or not dest or not origin.get('lat'):
        return {}
    dist_nm = haversine_nm(origin['lat'], origin['lon'], dest['lat'], dest['lon'])
    dist_mi = dist_nm * 1.15078
    dist_km = dist_nm * 1.852
    speed = velocity_kts if velocity_kts and velocity_kts > 50 else 450
    duration_h = dist_nm / speed
    elapsed_h = None
    remaining_h = None
    if progress is not None:
        elapsed_h = duration_h * progress
        remaining_h = max(0.0, duration_h - elapsed_h)
    return {
        'distance_nm': round(dist_nm, 1),
        'distance_mi': round(dist_mi, 1),
        'distance_km': round(dist_km, 1),
        'cruise_speed_kts': round(speed, 1),
        'duration_hours': round(duration_h, 2),
        'elapsed_hours': round(elapsed_h, 2) if elapsed_h is not None else None,
        'remaining_hours': round(remaining_h, 2) if remaining_h is not None else None,
        'duration_label': _fmt_duration(duration_h),
        'remaining_label': _fmt_duration(remaining_h) if remaining_h is not None else None,
    }


def _fmt_duration(hours):
    if hours is None:
        return None
    h = int(hours)
    m = int(round((hours - h) * 60))
    if h >= 24:
        d, h = divmod(h, 24)
        return f'{d}d {h}h {m}m'
    return f'{h}h {m}m'


def estimate_progress(lat, lon, origin, dest):
    total = haversine_nm(origin['lat'], origin['lon'], dest['lat'], dest['lon'])
    if total < 5:
        return 0.5
    flown = haversine_nm(origin['lat'], origin['lon'], lat, lon)
    return min(0.97, max(0.03, flown / total))


def plausible_callsign(callsign):
    cs = (callsign or '').strip()
    if len(cs) < 3:
        return False
    if cs.replace(' ', '').isdigit():
        return False
    return any(ch.isalpha() for ch in cs)


def _parse_route_field(route):
    if isinstance(route, (list, tuple)) and len(route) >= 2:
        return str(route[0]).strip().upper(), str(route[1]).strip().upper()
    if isinstance(route, str):
        if '-' in route:
            dep, arr = route.split('-', 1)
            return dep.strip().upper(), arr.strip().upper()
        if len(route) >= 6:
            return route[:4].strip().upper(), route[4:8].strip().upper()
    return None, None


def fetch_callsign_route(callsign):
    cs = (callsign or '').strip().upper()
    if len(cs) < 3:
        return None, None
    key = f'route:{cs}'
    cached = _cache_get(key, _ROUTE_TTL)
    if cached is not None:
        return cached

    dep, arr = None, None
    try:
        resp = requests.get(OPENSKY_ROUTES, params={'callsign': cs}, timeout=6)
        if resp.status_code == 200:
            payload = resp.json()
            rows = payload if isinstance(payload, list) else [payload] if isinstance(payload, dict) else []
            for row in rows:
                if not row:
                    continue
                dep, arr = _parse_route_field(row.get('route'))
                if dep and arr:
                    break
    except Exception as exc:
        print(f'OpenSky routes error for {cs}: {exc}')

    _cache_set(key, (dep, arr))
    return dep, arr


def _attach_route_metadata(flight, origin, dest):
    progress = flight.get('progress')
    if progress is None and origin and dest:
        progress = estimate_progress(
            flight['latitude'], flight['longitude'], origin, dest
        )
        flight['progress'] = round(progress, 3)
    leg = enrich_leg(origin, dest, flight.get('velocity'), progress)
    flight.update({
        'origin_icao': origin['icao'] if origin else None,
        'dest_icao': dest['icao'] if dest else None,
        'origin': origin,
        'dest': dest,
        'route_label': (
            f"{origin['icao']} ({origin['city']}, {origin['country']}) → "
            f"{dest['icao']} ({dest['city']}, {dest['country']})"
            if origin and dest and origin.get('city') else None
        ),
        **leg,
    })
    return flight


def nearest_airport(lat, lon, exclude_icao=None):
    best = None
    best_d = 1e12
    for apt in AIRPORTS:
        if exclude_icao and apt['icao'] == exclude_icao:
            continue
        d = haversine_nm(lat, lon, apt['lat'], apt['lon'])
        if d < best_d:
            best_d = d
            best = apt
    return best, best_d


def dead_reckon(lat, lon, heading_deg, dist_nm):
    lat_r = math.radians(lat)
    lon_r = math.radians(lon)
    brg = math.radians(heading_deg)
    ang_dist = dist_nm / 3440.065
    lat2 = math.asin(
        math.sin(lat_r) * math.cos(ang_dist)
        + math.cos(lat_r) * math.sin(ang_dist) * math.cos(brg)
    )
    lon2 = lon_r + math.atan2(
        math.sin(brg) * math.sin(ang_dist) * math.cos(lat_r),
        math.cos(ang_dist) - math.sin(lat_r) * math.sin(lat2),
    )
    return math.degrees(lat2), math.degrees(lon2)


def infer_route_for_flight(flight):
    lat = flight.get('latitude')
    lon = flight.get('longitude')
    heading = flight.get('heading') or 0
    velocity = flight.get('velocity') or 0
    alt = flight.get('altitude') or 0
    if lat is None or lon is None:
        return None, None
    if velocity < 80 or alt < 3000:
        return None, None

    origin, origin_dist = nearest_airport(lat, lon)
    if not origin or origin_dist > 900:
        return None, None

    ahead_lat, ahead_lon = dead_reckon(lat, lon, heading, 700)
    dest, _ = nearest_airport(ahead_lat, ahead_lon, exclude_icao=origin['icao'])
    if not dest or dest['icao'] == origin['icao']:
        dest, _ = nearest_airport(ahead_lat, ahead_lon)
    if not dest or dest['icao'] == origin['icao']:
        return None, None
    return origin, dest


def build_route_entry(flight):
    origin, dest = flight.get('origin'), flight.get('dest')
    if not origin or not dest:
        return None
    return {
        'id': f"route-{flight['id']}",
        'callsign': flight.get('callsign'),
        'origin': origin,
        'dest': dest,
        'progress': flight.get('progress'),
        'distance_mi': flight.get('distance_mi'),
        'distance_nm': flight.get('distance_nm'),
        'duration_hours': flight.get('duration_hours'),
        'remaining_hours': flight.get('remaining_hours'),
        'duration_label': flight.get('duration_label'),
        'remaining_label': flight.get('remaining_label'),
        'route_inferred': flight.get('route_inferred', False),
    }


def get_demo_payload():
    flights = []
    routes = []
    # Airline-to-aircraft-type mapping for realism
    AIRLINE_AIRCRAFT = {
        'AA': ['B738', 'B739', 'A320', 'B788', 'B789'],
        'UA': ['B738', 'B739', 'A320', 'B763', 'B789', 'B772'],
        'DL': ['B738', 'A321', 'B739', 'A320', 'B763', 'A332', 'A333'],
        'BA': ['A320', 'A321', 'A319', 'B788', 'B789', 'B77W', 'A388'],
        'LH': ['A320', 'A321', 'A319', 'CRJ9', 'E195', 'A359', 'A388'],
        'AF': ['A320', 'A321', 'A319', 'B77W', 'A359', 'A388'],
        'JL': ['B738', 'B739', 'A321', 'B788', 'B789', 'B77W', 'A359'],
        'EK': ['A388', 'B77W', 'B77L'],
        'AC': ['B738', 'A320', 'B788', 'B789', 'B77W', 'B763'],
        'QF': ['A321', 'A388', 'B788', 'B789', 'B738'],
    }
    for i in range(60):
        origin = random.choice(AIRPORTS)
        dest = random.choice([a for a in AIRPORTS if a['icao'] != origin['icao']])
        t = random.random()
        lat = origin['lat'] + (dest['lat'] - origin['lat']) * t
        lon = origin['lon'] + (dest['lon'] - origin['lon']) * t
        airline_code = random.choice(["AA", "UA", "DL", "BA", "LH", "AF", "JL", "EK", "AC", "QF"])
        aircraft_types = AIRLINE_AIRCRAFT.get(airline_code, ['B738', 'A320'])
        aircraft_type = random.choice(aircraft_types)
        callsign = (
            f'{airline_code}'
            f'{random.randint(100, 9999):04d}'
        )
        # Compute great-circle bearing at current progress point for realistic heading
        bearing = _great_circle_bearing(origin['lat'], origin['lon'], dest['lat'], dest['lon'])
        # Add slight variation but keep heading aligned with route direction
        heading = (bearing + random.uniform(-15, 15)) % 360
        # Realistic altitude profile: lower during climb/descent phases
        if t < 0.15:
            alt = int(8000 + t / 0.15 * 20000)  # climbing from 8k to 28k
            vertical_speed = random.randint(1500, 3000)  # ft/min climb rate
        elif t > 0.85:
            alt = int(38000 - (t - 0.85) / 0.15 * 20000)  # descending from 38k to 18k
            vertical_speed = random.randint(-2000, -1000)  # ft/min descent rate
        else:
            alt = random.randint(34000, 40000)  # cruise altitude
            vertical_speed = random.randint(-200, 200)  # turbulence/cruise

        # Realistic speed profile (knots)
        if t < 0.15 or t > 0.85:
            velocity = random.uniform(280, 400)  # slower during climb/descent
        else:
            velocity = random.uniform(460, 560)  # cruise speed

        flight = {
            'id': f'demo-{i}',
            'callsign': callsign,
            'latitude': lat,
            'longitude': lon,
            'altitude': alt,
            'vertical_speed': vertical_speed,
            'velocity': velocity,
            'heading': round(heading, 1),
            'progress': round(t, 3),
            'on_ground': False,
            'aircraft_type': aircraft_type,
        }
        flight['airline'] = _resolve_airline(callsign)
        _attach_route_metadata(flight, origin, dest)
        _enrich_flight_with_fleet(flight)
        flights.append(flight)
        r = build_route_entry(flight)
        if r:
            routes.append(r)

    return {
        'time': time.time(),
        'source': 'demo',
        'flights': flights,
        'routes': routes,
    }


def _parse_adsbiol_aircraft(ac):
    """Map one adsb.lol aircraft dict to the internal flight dict format."""
    alt_raw = ac.get('alt_baro') or ac.get('alt_geom')
    if isinstance(alt_raw, str):   # adsb.lol sends the string 'ground'
        alt_ft, on_ground = 0, True
    else:
        alt_ft = int(alt_raw or 0)
        on_ground = alt_ft < 200 and (ac.get('gs') or 0) < 40

    callsign = (ac.get('flight') or ac.get('hex', '')).strip()
    return {
        'id':           ac.get('hex', ''),
        'callsign':     callsign,
        'latitude':     ac.get('lat'),
        'longitude':    ac.get('lon'),
        'altitude':     alt_ft,                                # feet — no conversion needed
        'velocity':     round(float(ac.get('gs') or 0), 1),   # knots — no conversion needed
        'heading':      round(float(ac.get('track') or 0), 1),
        'vertical_speed': int(ac.get('baro_rate') or ac.get('geom_rate') or 0),  # ft/min
        'on_ground':    on_ground,
        'aircraft_type': (ac.get('t') or '').strip(),
        'registration': (ac.get('r') or '').strip(),
        'squawk':       (ac.get('squawk') or ''),
    }


def _fetch_adsbiol_states():
    """
    Query adsb.lol across two broad regions, deduplicate by ICAO24 hex,
    return a list of raw internal flight dicts (or None on total failure).
    """
    seen = {}
    errors = 0
    for lat, lon, dist in _ADSBIOL_REGIONS:
        url = f'{ADSBIOL_BASE}/lat/{lat}/lon/{lon}/dist/{dist}'
        try:
            resp = requests.get(url, timeout=15,
                                headers={'User-Agent': 'SkyPulse/0.2 (+self-hosted)'})
            if resp.status_code != 200:
                errors += 1
                continue
            for ac in resp.json().get('ac') or []:
                if ac.get('lat') is None or ac.get('lon') is None:
                    continue
                hex_id = ac.get('hex')
                if hex_id and hex_id not in seen:
                    seen[hex_id] = _parse_adsbiol_aircraft(ac)
        except Exception as exc:
            print(f'adsb.lol region ({lat},{lon}) error: {exc}')
            errors += 1

    if errors == len(_ADSBIOL_REGIONS):
        return None   # all regions failed — caller should try next source
    return list(seen.values())


def _hexdb_enrich(flights, budget=20):
    """
    Fill missing aircraft_type on flights whose ICAO24 hex is known,
    using HexDB.io (free, no key, 7-day cached).  Runs at most `budget`
    HTTP requests per call so it never blocks a refresh cycle.
    """
    spent = 0
    for flight in flights:
        if spent >= budget:
            break
        if flight.get('aircraft_type'):
            continue
        hex_id = flight.get('id', '')
        if not hex_id or len(hex_id) != 6:
            continue
        cache_key = f'hexdb:{hex_id}'
        cached = _cache_get(cache_key, _HEXDB_TTL)
        if cached is not None:
            flight['aircraft_type'] = cached
            continue
        try:
            resp = requests.get(f'{HEXDB_BASE}/{hex_id}', timeout=4,
                                headers={'User-Agent': 'SkyPulse/0.2'})
            if resp.status_code == 200:
                data = resp.json()
                itype = (data.get('ICAOTypeCode') or '').strip()
                _cache_set(cache_key, itype)
                if itype:
                    flight['aircraft_type'] = itype
            spent += 1
        except Exception:
            spent += 1


def _build_payload_from_flights(raw_flights, source_tag):
    """
    Shared post-processing pipeline: strip ground traffic, do route
    lookups (parallelised), infer missing routes, and return the cache
    payload dict.  Accepts a list of internal flight dicts from any source.
    """
    # Enrich airline + fleet first (cheap, in-process)
    for flight in raw_flights:
        callsign = flight.get('callsign', '')
        flight['airline'] = _resolve_airline(callsign)
        _enrich_flight_with_fleet(flight)

    # Gather unique callsigns that need a route lookup and aren't cached yet
    ROUTE_BUDGET = 60
    unique_cs = []
    seen_cs = set()
    for flight in raw_flights:
        cs = flight.get('callsign', '')
        if plausible_callsign(cs) and cs not in seen_cs:
            cache_key = f'route:{cs.strip().upper()}'
            if _cache_get(cache_key, _ROUTE_TTL) is None:
                unique_cs.append(cs)
                seen_cs.add(cs)
            if len(unique_cs) >= ROUTE_BUDGET:
                break

    # Parallel route lookups — 20 workers, 6s per request → ~3s wall time
    # Do NOT use the context-manager form: __exit__ calls shutdown(wait=True)
    # which blocks until every future finishes even when as_completed times out.
    if unique_cs:
        pool = ThreadPoolExecutor(max_workers=20)
        futures = {pool.submit(fetch_callsign_route, cs): cs for cs in unique_cs}
        try:
            for _ in as_completed(futures, timeout=12):
                pass
        except Exception:
            pass
        finally:
            pool.shutdown(wait=False, cancel_futures=True)

    # Resolve routes from (warm) cache only — never make HTTP requests here
    route_pairs = {}
    for flight in raw_flights:
        cs = flight.get('callsign', '')
        if not plausible_callsign(cs):
            continue
        if cs not in route_pairs:
            cache_key = f'route:{cs.strip().upper()}'
            cached_route = _cache_get(cache_key, _ROUTE_TTL)
            dep, arr = cached_route if cached_route else (None, None)
            if dep and arr:
                origin = airport_for_icao(dep)
                dest   = airport_for_icao(arr)
                if origin.get('lat') and dest.get('lat'):
                    route_pairs[cs] = (origin, dest)
                else:
                    route_pairs[cs] = (None, None)
            else:
                route_pairs[cs] = (None, None)
        origin, dest = route_pairs[cs]
        if origin and dest:
            _attach_route_metadata(flight, origin, dest)

    flights = [f for f in raw_flights if not f.get('on_ground')][:150]

    inferred = 0
    for flight in flights:
        if flight.get('origin') and flight.get('dest'):
            continue
        if inferred >= 45:
            break
        origin, dest = infer_route_for_flight(flight)
        if origin and dest:
            _attach_route_metadata(flight, origin, dest)
            flight['route_inferred'] = True
            inferred += 1

    routes = [r for f in flights
              if f.get('origin') and f.get('dest')
              for r in [build_route_entry(f)] if r]

    return {
        'time':    time.time(),
        'source':  source_tag,
        'flights': flights,
        'routes':  routes[:40],
    }


def fetch_live_payload(bbox=None):
    cached = _cache_get('opensky_payload', _LIVE_TTL)
    if cached:
        return cached

    # ── Source 1: adsb.lol (primary — free community feeder, no key) ──────────
    raw_flights = _fetch_adsbiol_states()
    if raw_flights is not None:
        _hexdb_enrich(raw_flights)
        payload = _build_payload_from_flights(raw_flights, 'adsb.lol')
        _cache_set('opensky_payload', payload)
        print(f'adsb.lol: {len(payload["flights"])} flights, '
              f'{len(payload["routes"])} routes')
        return payload

    # ── Source 2: OpenSky Network (fallback — free registered account) ────────
    # Set OPENSKY_USER / OPENSKY_PASS in .env for authenticated access
    # (4 000 credits/day vs 400 anonymous).
    import os
    os_user = os.getenv('OPENSKY_USER')
    os_pass = os.getenv('OPENSKY_PASS')
    auth = (os_user, os_pass) if os_user and os_pass else None

    try:
        params = {}
        if bbox:
            parts = [p.strip() for p in bbox.split(',')]
            if len(parts) == 4:
                params['lamin'], params['lomin'], params['lamax'], params['lomax'] = parts

        resp = requests.get(OPENSKY_STATES, params=params,
                            auth=auth, timeout=12)
        if resp.status_code == 200:
            raw = resp.json()
            os_flights = []
            for state in (raw.get('states') or []):
                if not state or len(state) < 8:
                    continue
                lat, lon = state[6], state[5]
                if lat is None or lon is None:
                    continue
                callsign = (state[1] or '').strip()
                flight = {
                    'id':         str(state[0]),
                    'callsign':   callsign or str(state[0]),
                    'latitude':   lat,
                    'longitude':  lon,
                    # state[7] is baro altitude in metres → convert to feet
                    'altitude':   round((state[7] or 0) * 3.28084),
                    'velocity':   round((state[9] if len(state) > 9 and state[9] is not None else 0) * 1.94384, 1),
                    'heading':    state[10] if len(state) > 10 and state[10] is not None else 0,
                    'on_ground':  bool(state[8]) if len(state) > 8 else False,
                    'origin_country': state[2] if len(state) > 2 else None,
                }
                if len(state) > 11 and state[11] is not None:
                    flight['vertical_speed'] = int(state[11] * 196.85)
                if len(state) > 13 and state[13]:
                    flight['aircraft_type'] = state[13]
                os_flights.append(flight)

            if os_flights:
                _hexdb_enrich(os_flights, budget=20)
                payload = _build_payload_from_flights(os_flights, 'opensky')
                _cache_set('opensky_payload', payload)
                print(f'OpenSky: {len(payload["flights"])} flights')
                return payload
    except Exception as exc:
        print(f'OpenSky fallback error: {exc}')

    # ── Source 3: demo data (last resort) ─────────────────────────────────────
    print('All live sources unavailable — serving demo data')
    return get_demo_payload()


def _point_in_ring(lon, lat, ring):
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        intersect = ((yi > lat) != (yj > lat)) and (
            lon < (xj - xi) * (lat - yi) / ((yj - yi) or 1e-12) + xi
        )
        if intersect:
            inside = not inside
        j = i
    return inside


def _country_at(lat, lon, geo):
    for feat in geo.get('features', []):
        name = feat.get('properties', {}).get('name') or feat.get('properties', {}).get('ADMIN')
        geom = feat.get('geometry') or {}
        gtype = geom.get('type')
        coords = geom.get('coordinates') or []
        if gtype == 'Polygon':
            if _point_in_ring(lon, lat, coords[0]):
                return name
        elif gtype == 'MultiPolygon':
            for poly in coords:
                if poly and _point_in_ring(lon, lat, poly[0]):
                    return name
    return None


def load_countries_geo():
    cached = _cache_get('countries_geo_ne110', _GEO_TTL)
    if cached and cached.get('features'):
        return cached
    try:
        resp = requests.get(COUNTRIES_GEOJSON_URL, timeout=20)
        resp.raise_for_status()
        data = resp.json()
        if not data.get('features'):
            raise ValueError('empty countries geojson')
        _cache_set('countries_geo_ne110', data)
        return data
    except Exception as exc:
        print(f'Countries geo load failed: {exc}')
        return {'type': 'FeatureCollection', 'features': []}


@api_bp.route('/api/flights')
def get_flights():
    global _last_force_refresh
    if request.args.get('refresh'):
        now = time.time()
        if now - _last_force_refresh >= _REFRESH_COOLDOWN:
            _cache.pop('opensky_payload', None)
            _last_force_refresh = now
    bbox = request.args.get('bbox')
    data = fetch_live_payload(bbox)
    return jsonify({
        'flights': data.get('flights', []),
        'routes': data.get('routes', []),
        'count': len(data.get('flights', [])),
        'timestamp': data.get('time', time.time()),
        'source': data.get('source', 'unknown'),
    })


@api_bp.route('/api/airports')
def get_airports():
    return jsonify({'airports': AIRPORTS, 'count': len(AIRPORTS)})


@api_bp.route('/api/geo/countries')
def get_countries_geo():
    return jsonify(load_countries_geo())


@api_bp.route('/api/country')
def lookup_country():
    try:
        lat = float(request.args.get('lat', ''))
        lon = float(request.args.get('lon', ''))
    except ValueError:
        return jsonify({'error': 'lat and lon required'}), 400
    name = _country_at(lat, lon, load_countries_geo())
    return jsonify({'country': name, 'lat': lat, 'lon': lon})

# ── Tier 1: Airline detail endpoint ────────────────────────
@api_bp.route('/api/airline/<callsign>')
def get_airline(callsign):
    cs = (callsign or '').strip().upper()
    airline_name = _resolve_airline(cs)
    if not airline_name:
        return jsonify({'error': 'unknown callsign'}), 404
    fleet_info = _FLEET_DB.get(airline_name, {})
    # Count active flights for this airline from cache
    payload = _cache_get('opensky_payload', _STATES_TTL) or get_demo_payload()
    active_flights = [f for f in payload.get('flights', []) if f.get('airline') == airline_name]
    on_ground = [f for f in active_flights if f.get('on_ground')]
    return jsonify({
        'name': airline_name,
        'iata': fleet_info.get('iata', ''),
        'fleet': fleet_info.get('fleet', {}),
        'active_flights': len(active_flights),
        'flights_on_ground': len(on_ground),
    })


# ── Tier 3: Aircraft types endpoint (server-side TYPE_DB) ──
@api_bp.route('/api/aircraft-types')
def get_aircraft_types():
    result = {}
    for code, entry in _TYPE_DB.items():
        result[code] = {
            'name': entry.get('name', ''),
            'cat': entry.get('cat', 'unknown'),
            'mfr': entry.get('mfr', 'unknown'),
        }
    return jsonify(result)


# ── Tier 2: Route density heatmap ──────────────────────────
def _compute_route_density(flights, grid_size=3):
    """Grid-based spatial hashing on globe surface. Bucket flights into lat/lon cells."""
    cells = {}
    for f in flights:
        lat = f.get('latitude')
        lon = f.get('longitude')
        if lat is None or lon is None:
            continue
        grid_lat = round(lat / grid_size) * grid_size
        grid_lon = round(lon / grid_size) * grid_size
        key = (grid_lat, grid_lon)
        cells[key] = cells.get(key, 0) + 1

    # Build hot_routes from high-density adjacent cells
    hot_routes = []
    cell_list = [{'lat': k[0], 'lon': k[1], 'count': v} for k, v in cells.items()]
    cell_list.sort(key=lambda x: -x['count'])

    return {
        'cells': cell_list[:200],  # top 200 density cells
        'hot_routes': cell_list[:20],  # top 20 corridors
        'max_density': max((v for v in cells.values()), default=1),
    }


@api_bp.route('/api/heatmap/cached')
def get_heatmap():
    payload = _cache_get('opensky_payload', _STATES_TTL) or get_demo_payload()
    flights = payload.get('flights', [])
    return jsonify(_compute_route_density(flights))
