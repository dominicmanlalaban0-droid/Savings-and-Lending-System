from fractions import Fraction as F
import datetime as dt, calendar, json, sys
def rhu(q): return (2*q.numerator+q.denominator)//(2*q.denominator) if q>=0 else -((2*(-q).numerator+q.denominator)//(2*q.denominator))
def accrue(P,rate,a,b):
    s=F(0); d=a
    while d<b:
        s+=F(P)*F(rate)/100/calendar.monthrange(d.year,d.month)[1]; d+=dt.timedelta(1)
    return s
def run(name,P,rate,start,pays):
    princ=P; unpaid=0; carry=F(0); last=start; out=[]
    for (day,amt) in pays:
        ex=accrue(princ,rate,last,day)+carry; post=rhu(ex); carry=ex-post; last=day
        owed=unpaid+post; ip=min(amt,owed); pp=amt-ip; assert pp<=princ
        unpaid=owed-ip; princ-=pp
        out.append(dict(date=str(day),payment=amt,interest_posted=post,interest_paid=ip,principal_paid=pp,unpaid_interest=unpaid,principal_after=princ,carry=f"{carry.numerator}/{carry.denominator}"))
    return dict(name=name,principal=P,monthly_rate_percent=str(rate),release=str(start),events=out)
D=dt.date
fx=[
 run('F1 member 5%: regular, early, partial-principal, payoff',1000000,5,D(2026,1,15),[(D(2026,2,15),200000),(D(2026,3,15),300000),(D(2026,4,10),30000),(D(2026,5,20),626740)]),
 run('F2 member 5%: payment below interest, late, two payments same day, leap Feb',500000,5,D(2028,1,31),[(D(2028,2,29),10000),(D(2028,4,15),50000),(D(2028,4,15),100000),(D(2028,6,1),0)]),
 run('F3 rate 10% (non-member rate, engine only): single payoff after 45 days',300000,10,D(2026,11,20),[(D(2027,1,4),0)]),
]
# make F2/F3 final zero-payment events quotes: replace with payoff amounts
for f in fx:
    e=f['events'][-1]
    if e['payment']==0: e['payoff_quote']=e['principal_after']+e['unpaid_interest']
json.dump(fx,sys.stdout,indent=1)
