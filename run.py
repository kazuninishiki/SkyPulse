from app import create_app
from app.config import Config

def main():
    app = create_app()
    host, port = Config.HOST, Config.PORT
    bind = host if host not in ('0.0.0.0', '::') else 'localhost'
    print(f"SkyPulse 3D Flight Simulator running at http://{bind}:{port}")
    print("Access the live globe visualization in your browser")
    app.run(host=host, port=port, debug=Config.DEBUG)

if __name__ == "__main__":
    main()
