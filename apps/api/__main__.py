import argparse

import uvicorn

from .service import Settings, create_app

def main():
    parser = argparse.ArgumentParser(description="Start the MAXXSCAN unified API on loopback.")
    parser.add_argument("--port", type=int, default=8400)
    parser.add_argument("--concurrency", type=int, default=2)
    parser.add_argument("--queue-size", type=int, default=10)
    parser.add_argument("--max-reports", type=int, default=128)
    parser.add_argument("--rate-per-minute", type=int, default=5)
    parser.add_argument("--ttl-seconds", type=float, default=1800)
    parser.add_argument("--engine-seconds", type=float, default=45)
    parser.add_argument("--scan-seconds", type=float, default=50)
    options = vars(parser.parse_args())
    port = options.pop("port")
    uvicorn.run(create_app(Settings(**options)), host="127.0.0.1", port=port,
                access_log=False, proxy_headers=False, server_header=False)

if __name__ == "__main__":
    main()
