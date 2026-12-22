//+------------------------------------------------------------------+
//| zonewatch_ea.mq5                                                 |
//| ZoneWatch free path: the EA polls ZoneWatch for orders and posts |
//| back account state, open positions and quotes.                  |
//|                                                                  |
//| Deploy on one chart of the Exness MT5 demo terminal. The EA can  |
//| trade any symbol the server names in /api/ea/poll's reply, not   |
//| just its chart symbol.                                           |
//|                                                                  |
//| IMPORTANT: Atlaas documents that EAs on its hosted terminals     |
//| cannot call WebRequest (the terminal has no allowed URLs). This  |
//| file is ready for a terminal that allows outbound HTTP (a        |
//| self-hosted MT5, or Atlaas if they allow the URL). Until then,   |
//| use the Atlaas API adapter while the trial key works, or the     |
//| local MT5 bridge in this folder.                                 |
//+------------------------------------------------------------------+
#property copyright "ZoneWatch"
#property version   "1.00"
#property strict

#include <Trade\Trade.mqh>

input group "Atlaas"
input long   InpMagic      = 1000;                       // Magic number (Atlaas sets this)
input bool   InpAllowReal  = false;                      // Allow a real-money account

input group "ZoneWatch"
input string InpUrl        = "https://zonewatch.de.deplexo.com"; // ZoneWatch base URL
input string InpToken      = "";                         // EA token (x-ea-token)
input int    InpPollMs     = 1000;                       // Poll interval in milliseconds
input string InpSymbols    = "XAUUSD,USTEC,BTCUSD,EURUSD,GBPUSD,USDCHF,USDJPY,USDCAD,AUDUSD,AUDJPY,NZDJPY"; // Symbols to quote

CTrade trade;
uint   lastPollTick = 0;
bool   allowed      = false;

void AtlasAlert(string message, string level = "INFO")
{
   StringReplace(message, "\\", "\\\\");
   StringReplace(message, "\"", "\\\"");
   Print("ATLAS_ALERT {\"message\":\"", message, "\",\"symbol\":\"", _Symbol, "\",\"level\":\"", level, "\"}");
}

int OnInit()
{
   if(InpMagic <= 0)
   {
      Print("InpMagic must be a positive number");
      return INIT_PARAMETERS_INCORRECT;
   }
   if(!InpAllowReal && !MQLInfoInteger(MQL_TESTER)
      && AccountInfoInteger(ACCOUNT_TRADE_MODE) == ACCOUNT_TRADE_MODE_REAL)
   {
      AtlasAlert("Real account and InpAllowReal is off: not trading", "ERROR");
      return INIT_FAILED;
   }
   if(StringLen(InpToken) < 16)
   {
      Print("InpToken must be at least 16 characters");
      return INIT_FAILED;
   }
   if(StringLen(InpUrl) < 8)
   {
      Print("InpUrl is empty");
      return INIT_FAILED;
   }
   trade.SetExpertMagicNumber((ulong)InpMagic);
   trade.SetTypeFillingBySymbol(_Symbol);
   EventSetMillisecondTimer(InpPollMs);
   PrintFormat("ZoneWatch EA started: magic %I64d, poll %d ms", InpMagic, InpPollMs);
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
}

void OnTick()
{
   // Timer drives the poll; OnTick keeps a chart tick from delaying nothing.
}

void OnTimer()
{
   Poll();
}

string JsonQuote(string key, double bid, double ask, double ltp)
{
   return StringFormat("\"%s\":{\"bid\":%.8f,\"ask\":%.8f,\"ltp\":%.8f}", key, bid, ask, ltp);
}

string BuildPollBody()
{
   string body = "{";
   body += "\"account\":{";
   body += StringFormat("\"login\":%I64d,", AccountInfoInteger(ACCOUNT_LOGIN));
   body += "\"server\":\"" + AccountInfoString(ACCOUNT_SERVER) + "\",";
   body += "\"currency\":\"" + AccountInfoString(ACCOUNT_CURRENCY) + "\",";
   body += StringFormat("\"balance\":%.2f,\"equity\":%.2f,", AccountInfoDouble(ACCOUNT_BALANCE), AccountInfoDouble(ACCOUNT_EQUITY));
   body += StringFormat("\"leverage\":%I64d,", AccountInfoInteger(ACCOUNT_LEVERAGE));
   long mode = AccountInfoInteger(ACCOUNT_TRADE_MODE);
   string modeName = mode == ACCOUNT_TRADE_MODE_DEMO ? "DEMO" : mode == ACCOUNT_TRADE_MODE_CONTEST ? "CONTEST" : "REAL";
   body += "\"tradeMode\":\"" + modeName + "\"";
   body += "},";

   // Open positions
   body += "\"positions\":[";
   int total = PositionsTotal();
   bool first = true;
   for(int i = 0; i < total; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      string sym = PositionGetString(POSITION_SYMBOL);
      string side = PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? "BUY" : "SELL";
      if(!first) body += ",";
      first = false;
      body += StringFormat(
         "{\"ticket\":\"%I64u\",\"symbol\":\"%s\",\"side\":\"%s\",\"lots\":%.4f,\"entry\":%.8f,\"sl\":%.8f,\"tp\":%.8f,\"profit\":%.2f,\"magic\":%I64d}",
         ticket, sym, side,
         PositionGetDouble(POSITION_VOLUME),
         PositionGetDouble(POSITION_PRICE_OPEN),
         PositionGetDouble(POSITION_SL),
         PositionGetDouble(POSITION_TP),
         PositionGetDouble(POSITION_PROFIT),
         PositionGetInteger(POSITION_MAGIC));
   }
   body += "],";

   // Quotes
   body += "\"quotes\":{";
   string symbols[];
   int n = StringSplit(InpSymbols, ',', symbols);
   bool firstQ = true;
   for(int i = 0; i < n; i++)
   {
      string sym = symbols[i];
      StringTrimLeft(sym);
      StringTrimRight(sym);
      if(StringLen(sym) == 0) continue;
      SymbolSelect(sym, true);
      MqlTick tick;
      if(!SymbolInfoTick(sym, tick)) continue;
      if(tick.bid <= 0 && tick.ask <= 0) continue;
      if(!firstQ) body += ",";
      firstQ = false;
      body += JsonQuote(sym, tick.bid, tick.ask, tick.last > 0 ? tick.last : (tick.bid + tick.ask) / 2.0);
   }
   body += "}}";
   return body;
}

void Poll()
{
   uint now = GetTickCount();
   if(now - lastPollTick < (uint)MathMax(250, InpPollMs)) return;
   lastPollTick = now;

   string url = InpUrl;
   if(StringSubstr(url, StringLen(url) - 1, 1) == "/")
      url = StringSubstr(url, 0, StringLen(url) - 1);
   url += "/api/ea/poll?format=text";

   string body = BuildPollBody();
   string headers = "Content-Type: application/json\r\nx-ea-token: " + InpToken + "\r\n";
   char post[], result[];
   StringToCharArray(body, post, 0, StringLen(body));
   ArrayResize(post, StringLen(body));
   string resultHeaders;
   ResetLastError();
   int code = WebRequest("POST", url, headers, 5000, post, result, resultHeaders);
   if(code != 200)
   {
      if(code == -1)
         PrintFormat("ZoneWatch EA: WebRequest failed (%d). Add %s to Tools > Options > Expert Advisors > Allow WebRequest.", GetLastError(), InpUrl);
      return;
   }
   string text = CharArrayToString(result);
   string lines[];
   int count = StringSplit(text, '\n', lines);
   for(int i = 0; i < count; i++)
   {
      string line = lines[i];
      StringTrimLeft(line);
      StringTrimRight(line);
      if(StringSubstr(line, 0, 4) != "CMD|") continue;
      ExecuteCommand(line);
   }
}

void Result(string id, bool ok, string extra, string error)
{
   string url = InpUrl;
   if(StringSubstr(url, StringLen(url) - 1, 1) == "/")
      url = StringSubstr(url, 0, StringLen(url) - 1);
   url += "/api/ea/result";
   string body = "{\"id\":\"" + id + "\",\"ok\":" + (ok ? "true" : "false");
   if(StringLen(extra) > 0) body += "," + extra;
   if(StringLen(error) > 0)
   {
      StringReplace(error, "\\", "\\\\");
      StringReplace(error, "\"", "\\\"");
      body += ",\"error\":\"" + error + "\"";
   }
   body += "}";
   string headers = "Content-Type: application/json\r\nx-ea-token: " + InpToken + "\r\n";
   char post[], result[];
   StringToCharArray(body, post, 0, StringLen(body));
   ArrayResize(post, StringLen(body));
   string resultHeaders;
   int code = WebRequest("POST", url, headers, 5000, post, result, resultHeaders);
   if(code != 200)
      PrintFormat("ZoneWatch EA: result post failed (%d) for %s", code, id);
}

ulong FindPositionTicket(string symbol)
{
   ulong newest = 0;
   datetime newestTime = 0;
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(PositionGetString(POSITION_SYMBOL) != symbol) continue;
      if(PositionGetInteger(POSITION_MAGIC) != InpMagic) continue;
      datetime t = (datetime)PositionGetInteger(POSITION_TIME);
      if(newest == 0 || t >= newestTime)
      {
         newest = ticket;
         newestTime = t;
      }
   }
   return newest;
}

void ExecuteCommand(string line)
{
   string fields[];
   int n = StringSplit(line, '|', fields);
   if(n < 3) return;
   string id = fields[1];
   string type = fields[2];

   if(AccountInfoInteger(ACCOUNT_TRADE_MODE) != ACCOUNT_TRADE_MODE_DEMO && !InpAllowReal)
   {
      Result(id, false, "", "account is not demo");
      return;
   }

   if(type == "OPEN" && n >= 8)
   {
      string symbol = fields[3];
      string side = fields[4];
      double lots = StringToDouble(fields[5]);
      double sl = StringToDouble(fields[6]);
      double tp = StringToDouble(fields[7]);
      if(!SymbolSelect(symbol, true))
      {
         Result(id, false, "", "symbol not available: " + symbol);
         return;
      }
      trade.SetTypeFillingBySymbol(symbol);
      bool isBuy = side == "BUY";
      double price = isBuy ? SymbolInfoDouble(symbol, SYMBOL_ASK) : SymbolInfoDouble(symbol, SYMBOL_BID);
      bool ok = isBuy
         ? trade.Buy(lots, symbol, price, sl, tp, "zone-watch")
         : trade.Sell(lots, symbol, price, sl, tp, "zone-watch");
      if(ok)
      {
         ulong ticket = FindPositionTicket(symbol);
         string extra = StringFormat("\"ticket\":\"%I64u\",\"price\":%.8f,\"lots\":%.4f", ticket, trade.ResultPrice(), lots);
         Result(id, true, extra, "");
      }
      else
      {
         Result(id, false, "", StringFormat("retcode %d: %s", trade.ResultRetcode(), trade.ResultRetcodeDescription()));
      }
      return;
   }

   if(type == "MODIFY" && n >= 5)
   {
      ulong ticket = (ulong)StringToInteger(fields[3]);
      double sl = StringToDouble(fields[4]);
      double tp = 0;
      bool hasTp = false;
      if(n >= 6 && StringLen(fields[5]) > 0)
      {
         tp = StringToDouble(fields[5]);
         hasTp = true;
      }
      if(!PositionSelectByTicket(ticket))
      {
         Result(id, false, "", "position not found");
         return;
      }
      if(!hasTp) tp = PositionGetDouble(POSITION_TP);
      bool ok = trade.PositionModify(ticket, sl, tp);
      if(ok)
      {
         string extra = StringFormat("\"sl\":%.8f,\"tp\":%.8f", sl, tp);
         Result(id, true, extra, "");
      }
      else
         Result(id, false, "", StringFormat("retcode %d: %s", trade.ResultRetcode(), trade.ResultRetcodeDescription()));
      return;
   }

   if(type == "CLOSE" && n >= 4)
   {
      ulong ticket = (ulong)StringToInteger(fields[3]);
      if(!PositionSelectByTicket(ticket))
      {
         Result(id, false, "", "position not found");
         return;
      }
      bool ok = trade.PositionClose(ticket);
      if(ok) Result(id, true, "", "");
      else Result(id, false, "", StringFormat("retcode %d: %s", trade.ResultRetcode(), trade.ResultRetcodeDescription()));
      return;
   }

   Result(id, false, "", "unknown command");
}
