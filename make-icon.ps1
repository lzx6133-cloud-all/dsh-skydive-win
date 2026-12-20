Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase
Set-Location $PSScriptRoot
$canvas=[Windows.Markup.XamlReader]::Parse([IO.File]::ReadAllText("$pwd\whale.xaml"))
$canvas.Measure([Windows.Size]::new(256,256))
$canvas.Arrange([Windows.Rect]::new(0,0,256,256))
$canvas.UpdateLayout()
$images=[ordered]@{}
foreach($n in 16,20,24,32,40,48,64,96,128,256){
 $bitmap=[Windows.Media.Imaging.RenderTargetBitmap]::new(1024,1024,384,384,[Windows.Media.PixelFormats]::Pbgra32)
 $bitmap.Render($canvas)
 $scaled=[Windows.Media.Imaging.TransformedBitmap]::new($bitmap,[Windows.Media.ScaleTransform]::new($n/1024,$n/1024))
 $png=[Windows.Media.Imaging.PngBitmapEncoder]::new()
 $png.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($scaled))
 $stream=[IO.MemoryStream]::new()
 $png.Save($stream)
 $images["$n"]=$stream.ToArray()
 if($n -in 256,32,16){[IO.File]::WriteAllBytes("$pwd\whale-$n.png",$stream.ToArray())}
 $stream.Dispose()
}
$out=[IO.BinaryWriter]::new([IO.File]::Create("$pwd\whale-pointer.ico"))
try{
 $out.Write([uint16]0);$out.Write([uint16]1);$out.Write([uint16]$images.Count)
 $offset=6+16*$images.Count
 foreach($k in $images.Keys){
   $out.Write([byte]([int]$k%256));$out.Write([byte]([int]$k%256));$out.Write([uint16]0)
   $out.Write([uint16]1);$out.Write([uint16]32);$out.Write([int]$images[$k].Length);$out.Write([int]$offset)
   $offset+=$images[$k].Length
 }
 foreach($data in $images.Values){$out.Write([byte[]]$data)}
}finally{$out.Dispose()}
