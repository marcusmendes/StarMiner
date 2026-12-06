import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import { TooltipModule } from 'primeng/tooltip';
import { ButtonModule } from 'primeng/button';

import { SystemComponent } from './system.component';
import { SystemApiService } from 'src/app/services/system.service';
import { provideHttpClient } from '@angular/common/http';
import { provideToastr } from 'ngx-toastr';

describe('SystemComponent', () => {
  let component: SystemComponent;
  let fixture: ComponentFixture<SystemComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      declarations: [SystemComponent],
      imports: [NoopAnimationsModule, TooltipModule, ButtonModule],
      providers: [provideHttpClient(), provideToastr()]
    })
    .compileComponents();

    fixture = TestBed.createComponent(SystemComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  const baseInfo: any = {
    boardVersion: '602',
    uptimeSeconds: 120,
    resetReason: 'Power-on reset',
    dvfsProfile: 3,
    watchdogResets: 2,
    cmlErrorCount: 4,
    ssid: 'net',
    wifiStatus: 'Connected!',
    wifiRSSI: -45,
    ipv4: '192.168.1.2',
    ipv6: 'fe80::1',
    macAddr: '00:11:22:33:44:55',
    cpuUsage: 10,
    freeHeap: 1000,
    freeHeapInternal: 1000,
    freeHeapSpiram: 1000,
    minFreeHeap: 900,
    maxAllocHeap: 800,
    version: 'v2.12.0',
    axeOSVersion: 'v2.12.0',
    idfVersion: 'v5.5.1',
  };

  const baseAsic: any = {
    deviceModel: 'Gamma',
    swarmColor: 'purple',
    asicCount: 1,
    ASICModel: 'BM1370',
  };

  it('should include DVFS Profile (Performance), ASIC Watchdog Resets, and PMBus CML Recoveries rows', () => {
    const rows = component.getSystemRows({
      info: { ...baseInfo, dvfsProfile: 3, watchdogResets: 2, cmlErrorCount: 4 },
      asic: baseAsic,
    });

    expect(rows.find(r => r.label === 'DVFS Profile')?.value).toBe('Performance');
    expect(rows.find(r => r.label === 'Pre-Watchdog Recoveries')?.value).toBe('0');
    expect(rows.find(r => r.label === 'ASIC Watchdog Resets')?.value).toBe('2');
    expect(rows.find(r => r.label === 'PMBus CML Recoveries')?.value).toBe('4');
  });

  it('should format Adaptive DVFS Profile, Adaptive Safe Point, and Pre-Watchdog Recoveries rows', () => {
    const adaptiveRows = component.getSystemRows({
      info: {
        ...baseInfo,
        dvfsProfile: 4,
        adaptiveBestFreq: 587.5,
        adaptiveBestVcore: 1140,
        preWatchdogRecoveries: 2,
      },
      asic: baseAsic,
    });

    expect(adaptiveRows.find(r => r.label === 'DVFS Profile')?.value).toBe('Adaptive');
    expect(adaptiveRows.find(r => r.label === 'Adaptive Safe Point')?.value).toBe('587.5 MHz @ 1140 mV');
    expect(adaptiveRows.find(r => r.label === 'Pre-Watchdog Recoveries')?.value).toBe('2');
  });

  it('should format Balanced and Manual DVFS Profile rows and default missing counters to 0', () => {
    const balancedRows = component.getSystemRows({
      info: { ...baseInfo, dvfsProfile: 2, watchdogResets: 1, cmlErrorCount: 3 },
      asic: baseAsic,
    });
    expect(balancedRows.find(r => r.label === 'DVFS Profile')?.value).toBe('Balanced');
    expect(balancedRows.find(r => r.label === 'ASIC Watchdog Resets')?.value).toBe('1');
    expect(balancedRows.find(r => r.label === 'PMBus CML Recoveries')?.value).toBe('3');

    const manualRows = component.getSystemRows({
      info: { ...baseInfo, dvfsProfile: 0, watchdogResets: undefined, cmlErrorCount: undefined },
      asic: baseAsic,
    });
    expect(manualRows.find(r => r.label === 'DVFS Profile')?.value).toBe('Manual');
    expect(manualRows.find(r => r.label === 'ASIC Watchdog Resets')?.value).toBe('0');
    expect(manualRows.find(r => r.label === 'PMBus CML Recoveries')?.value).toBe('0');
  });

  it('should display Stored Coredump summary when present and clear it via Clear Coredump button', () => {
    const presentRows = component.getSystemRows({
      info: { ...baseInfo, coredumpPresent: true, coredumpSummary: 'task=http_server pc=0x42001234' },
      asic: baseAsic,
    });
    const presentRow = presentRows.find(r => r.label === 'Stored Coredump');
    expect(presentRow?.value).toBe('task=http_server pc=0x42001234');
    expect(presentRow?.valueClass).toBe('text-orange-500');

    const cleanRows = component.getSystemRows({
      info: { ...baseInfo, coredumpPresent: false, coredumpSummary: '' },
      asic: baseAsic,
    });
    const cleanRow = cleanRows.find(r => r.label === 'Stored Coredump');
    expect(cleanRow?.value).toBe('None');
    expect(cleanRow?.valueClass).toBe('text-green-500');

    const sysService = TestBed.inject(SystemApiService);
    const clearSpy = spyOn(sysService, 'clearCoredump').and.returnValue(of({ cleared: true, message: 'Stored coredump cleared' }));

    component.combinedData$ = of({
      info: { ...baseInfo, coredumpPresent: true, coredumpSummary: 'task=http_server pc=0x42001234' },
      asic: baseAsic,
    });
    fixture.detectChanges();

    const clearBtn = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(btn => btn.textContent?.includes('Clear Coredump'));
    expect(clearBtn).toBeDefined();

    clearBtn!.click();
    fixture.detectChanges();

    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(component.coredumpCleared).toBeTrue();
    const afterText = fixture.nativeElement.textContent as string;
    expect(afterText).toContain('None');
    expect(afterText).not.toContain('Clear Coredump');
  });
});
